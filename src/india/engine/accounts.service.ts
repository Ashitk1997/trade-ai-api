import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BrokerRegistry } from '../broker/broker.registry';
import { BrokerCredentials } from '../broker/broker.types';
import { encrypt, indiaEncryptionKey } from '../common/encryption';
import { INDIA_CONNECTION } from '../india-database.module';
import { ConnectAccountDto, StartLoginDto } from './dto';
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
    return { brokerId, clientId, tokenExpiresAt, optionHistory, lastError };
  }

  connect(ownerId: string, input: ConnectAccountDto) {
    return this.save(ownerId, input.brokerId, {
      clientId: input.clientId.trim(),
      accessToken: input.accessToken.trim(),
    });
  }

  /** Returns the broker's login page. The broker then sends the browser back with a one-time token id. */
  async startLogin(ownerId: string, input: StartLoginDto) {
    const broker = this.brokers.get(input.brokerId);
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

  async finishLogin(ownerId: string, tokenId: string) {
    // Must match a login this user started, so a link from someone else cannot connect their account here.
    const started = await this.logins.findOneAndDelete({ ownerId, expiresAt: { $gt: new Date() } }).lean().exec();
    if (!started) throw new BadRequestException('This broker login was not started here or is too old. Start it again.');
    const broker = this.brokers.get(started.brokerId);
    const credentials = await this.brokerCall(() => broker.finishLogin!(tokenId));
    if (started.clientId && credentials.clientId !== started.clientId) {
      throw new BadRequestException('You logged in with a different client ID than the one entered.');
    }
    return this.save(ownerId, started.brokerId, credentials);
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
        tokenExpiresAt: tokenExpiry(credentials.accessToken),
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
    if (await this.trades.exists({ ownerId, status: 'OPEN' })) {
      throw new ConflictException('Close the open trades first.');
    }
  }
}
