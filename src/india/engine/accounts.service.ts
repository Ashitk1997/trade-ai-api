import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BrokerRegistry } from '../broker/broker.registry';
import { encrypt, indiaEncryptionKey } from '../common/encryption';
import { INDIA_CONNECTION } from '../india-database.module';
import { ConnectAccountDto } from './dto';
import { BrokerAccount, Trade } from './schemas';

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
    @InjectModel(Trade.name, INDIA_CONNECTION) private readonly trades: Model<Trade>,
    private readonly brokers: BrokerRegistry,
    private readonly config: ConfigService,
  ) {}

  /** The token itself is never returned. */
  async view(ownerId: string) {
    const row = await this.accounts.findOne({ ownerId }).lean().exec();
    if (!row) return null;
    const { brokerId, clientId, tokenExpiresAt, lastError } = row;
    return { brokerId, clientId, tokenExpiresAt, lastError };
  }

  async connect(ownerId: string, input: ConnectAccountDto) {
    const broker = this.brokers.get(input.brokerId);
    const current = await this.accounts.findOne({ ownerId }).lean().exec();
    // Open options are priced with the ids of the broker that opened them.
    if (current && current.brokerId !== input.brokerId) await this.assertNothingOpen(ownerId);
    const credentials = { clientId: input.clientId.trim(), accessToken: input.accessToken.trim() };
    try {
      await broker.verify(credentials);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Broker login failed.');
    }
    await this.accounts.updateOne({ ownerId }, {
      $set: {
        brokerId: input.brokerId,
        clientId: credentials.clientId,
        tokenCipher: encrypt(credentials.accessToken, indiaEncryptionKey(this.config)),
        tokenExpiresAt: tokenExpiry(credentials.accessToken),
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
