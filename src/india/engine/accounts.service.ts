import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BrokerRegistry } from '../broker/broker.registry';
import { BrokerCredentials, LOGIN_RETURN_PARAMS, LoginReturn } from '../broker/broker.types';
import { encrypt, indiaEncryptionKey } from '../common/encryption';
import { INDIA_CONNECTION } from '../india-database.module';
import { ConnectAccountDto, LiveLimitsDto, StartLoginDto } from './dto';
import { BrokerAccount, BrokerLogin, Trade } from './schemas';

const LOGIN_MINUTES = 15;

/** Expiry from the token itself when it is a JWT, else 24 hours, which is Dhan's limit. */
export function tokenExpiry(token: string): Date {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { exp?: number };
    if (Number(exp) > 0) return new Date(Number(exp) * 1000);
  } catch {
    /* not a JWT */
  }
  return new Date(Date.now() + 86_400_000);
}

@Injectable()
export class AccountsService {
  constructor(
    @InjectModel(BrokerAccount.name, INDIA_CONNECTION) private readonly accounts: Model<BrokerAccount>,
    @InjectModel(BrokerLogin.name, INDIA_CONNECTION) private readonly logins: Model<BrokerLogin>,
    @InjectModel(Trade.name, INDIA_CONNECTION) private readonly trades: Model<Trade>,
    private readonly brokers: BrokerRegistry,
    private readonly config: ConfigService,
  ) {}

  /** The token itself is never returned. */
  async view(ownerId: string) {
    const row = await this.accounts.findOne({ ownerId }).lean().exec();
    if (!row) return null;
    const { brokerId, clientId, tokenExpiresAt, optionHistory, lastError } = row;
    return {
      brokerId, clientId, tokenExpiresAt, optionHistory, lastError,
      liveMaxLots: row.liveMaxLots ?? 2, liveMaxDailyLoss: row.liveMaxDailyLoss ?? 5_000, liveHaltedDay: row.liveHaltedDay ?? '',
    };
  }

  async setLiveLimits(ownerId: string, input: LiveLimitsDto) {
    const $set: Record<string, number> = {};
    if (input.maxLots !== undefined) $set.liveMaxLots = input.maxLots;
    if (input.maxDailyLoss !== undefined) $set.liveMaxDailyLoss = input.maxDailyLoss;
    const { matchedCount } = await this.accounts.updateOne({ ownerId }, { $set }).exec();
    if (!matchedCount) throw new BadRequestException('Connect a broker account first.');
    return this.view(ownerId);
  }

  connect(ownerId: string, input: ConnectAccountDto) {
    const broker = this.brokers.get(input.brokerId);
    if (!broker.tokenSteps) throw new BadRequestException(`${broker.name} works only with its login page.`);
    this.assertEnabled(input.brokerId);
    return this.save(ownerId, input.brokerId, {
      clientId: input.clientId.trim(),
      accessToken: input.accessToken.trim(),
    });
  }

  /** Returns the broker's login page. The broker then sends the browser back with a one-time token id. */
  async startLogin(ownerId: string, input: StartLoginDto) {
    const broker = this.brokers.get(input.brokerId);
    this.assertEnabled(input.brokerId);
    const mode = broker.loginMode?.();
    if (!mode || !broker.startLogin) throw new BadRequestException(`Login with ${broker.name} is not set up on this server.`);
    const clientId = mode === 'client' ? input.clientId?.trim() ?? '' : '';
    if (mode === 'client' && !clientId) throw new BadRequestException('Enter the client ID first.');
    const url = await this.brokerCall(() => broker.startLogin!(clientId));
    await this.logins.updateOne({ ownerId }, {
      $set: { brokerId: input.brokerId, clientId, expiresAt: new Date(Date.now() + LOGIN_MINUTES * 60_000) },
    }, { upsert: true }).exec();
    return { url };
  }

  async finishLogin(ownerId: string, input: LoginReturn) {
    // Only what the broker's page sends back is passed on, and only when something came back at all.
    const back: LoginReturn = {};
    for (const key of LOGIN_RETURN_PARAMS) if (typeof input[key] === 'string' && input[key]) back[key] = input[key];
    if (!Object.keys(back).length) throw new BadRequestException('The broker did not send the login back. Log in again.');
    // Must match a login this user started, so a link from someone else cannot connect their account here.
    const started = await this.logins.findOneAndDelete({ ownerId, expiresAt: { $gt: new Date() } }).lean().exec();
    if (!started) throw new BadRequestException('This broker login was not started here or is too old. Start it again.');
    const broker = this.brokers.get(started.brokerId);
    if (!broker.finishLogin) throw new BadRequestException(`Login with ${broker.name} is not set up on this server.`);
    const credentials = await this.brokerCall(() => broker.finishLogin!(back));
    if (started.clientId && credentials.clientId !== started.clientId) {
      throw new BadRequestException('You logged in with a different client ID than the one entered.');
    }
    return this.save(ownerId, started.brokerId, credentials);
  }

  /** A broker the owner turned off takes no new logins. One already connected keeps working until disconnected. */
  private assertEnabled(brokerId: string) {
    if (!this.brokers.enabled(brokerId)) throw new BadRequestException(`${this.brokers.get(brokerId).name} is not offered right now.`);
  }

  private async brokerCall<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Broker login failed.');
    }
  }

  private async save(ownerId: string, brokerId: string, credentials: BrokerCredentials) {
    const broker = this.brokers.get(brokerId);
    const current = await this.accounts.findOne({ ownerId }).lean().exec();
    // Open options are priced with the ids of the broker that opened them.
    if (current && current.brokerId !== brokerId) await this.assertNothingOpen(ownerId);
    const { optionHistory } = await this.brokerCall(() => broker.verify(credentials));
    await this.accounts.updateOne({ ownerId }, {
      $set: {
        brokerId,
        clientId: credentials.clientId,
        tokenCipher: encrypt(credentials.accessToken, indiaEncryptionKey(this.config)),
        tokenExpiresAt: broker.tokenExpiresAt?.(credentials.accessToken) ?? tokenExpiry(credentials.accessToken),
        optionHistory,
        lastError: '',
      },
    }, { upsert: true }).exec();
    return this.view(ownerId);
  }

  async disconnect(ownerId: string) {
    await this.assertNothingOpen(ownerId);
    await this.accounts.deleteOne({ ownerId }).exec();
    return { ok: true };
  }

  private async assertNothingOpen(ownerId: string) {
    // A live buy order still working counts as open: its fill must be managed with this login.
    if (await this.trades.exists({ ownerId, $or: [{ status: 'OPEN' }, { liveStep: { $exists: true } }] })) {
      throw new ConflictException('Close the open trades first.');
    }
  }
}
