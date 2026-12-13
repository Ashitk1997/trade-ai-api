import { forwardRef, Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { TelegramClient } from 'telegram';
import { Logger as GramLogger, LogLevel } from 'telegram/extensions/Logger';
import { StringSession } from 'telegram/sessions';
import { CredentialEncryptionService } from '../brokers/credential-encryption.service';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import { TelegramGroupListenerService } from './telegram-group-listener.service';

/** Suppress GramJS console spam; we route real issues through Nest logger in armClientGuards. */
GramLogger.setLevel(LogLevel.NONE);

@Injectable()
export class TelegramMtprotoClientService {
  private readonly logger = new Logger(TelegramMtprotoClientService.name);
  private readonly clients = new Map<string, TelegramClient>();
  private readonly connecting = new Map<string, Promise<TelegramClient>>();
  private readonly gramjsLogger = new GramLogger(LogLevel.NONE);

  constructor(
    private readonly config: ConfigService,
    private readonly crypto: CredentialEncryptionService,
    @Inject(forwardRef(() => TelegramGroupListenerService))
    private readonly listener: TelegramGroupListenerService,
    @InjectModel(TelegramUserLink.name)
    private readonly links: Model<TelegramUserLink>,
  ) {}

  apiId(): number {
    const id = Number(this.config.get<string>('TELEGRAM_API_ID') ?? 0);
    if (!id) throw new ServiceUnavailableException('TELEGRAM_API_ID is not set.');
    return id;
  }

  apiHash(): string {
    const hash = (this.config.get<string>('TELEGRAM_API_HASH') ?? '').trim();
    if (!hash) throw new ServiceUnavailableException('TELEGRAM_API_HASH is not set.');
    return hash;
  }

  async getClient(ownerId: string): Promise<TelegramClient> {
    const inflight = this.connecting.get(ownerId);
    if (inflight) return inflight;

    const existing = this.clients.get(ownerId);
    if (existing?.connected) return existing;

    if (existing) {
      const promise = this.wakeClient(ownerId, existing);
      this.connecting.set(ownerId, promise);
      try {
        return await promise;
      } finally {
        this.connecting.delete(ownerId);
      }
    }

    const promise = this.connectFresh(ownerId);
    this.connecting.set(ownerId, promise);
    try {
      return await promise;
    } finally {
      this.connecting.delete(ownerId);
    }
  }

  async createEphemeralClient(sessionText = ''): Promise<TelegramClient> {
    return new TelegramClient(new StringSession(sessionText), this.apiId(), this.apiHash(), {
      connectionRetries: 8,
      retryDelay: 2000,
      autoReconnect: true,
      baseLogger: this.gramjsLogger,
    });
  }

  async persistSession(ownerId: string, client: TelegramClient, phoneMasked?: string): Promise<void> {
    const session = client.session.save() as unknown as string;
    const encrypted = this.crypto.encrypt(session);
    await this.links.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId) },
      {
        ownerId: new Types.ObjectId(ownerId),
        sessionCiphertext: encrypted.ciphertext,
        sessionIv: encrypted.iv,
        sessionAuthTag: encrypted.authTag,
        phoneNumberMasked: phoneMasked,
        status: 'connected',
        lastError: '',
        connectedAt: new Date(),
      },
      { upsert: true },
    ).exec();
    this.armClientGuards(client, ownerId);
    this.clients.set(ownerId, client);
  }

  async disconnect(ownerId: string): Promise<void> {
    const client = this.clients.get(ownerId);
    if (client) {
      await client.disconnect().catch(() => undefined);
      this.clients.delete(ownerId);
    }
    await this.links.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId) },
      { status: 'disconnected', lastError: '' },
    ).exec();
  }

  sessionForOwner(ownerId: string): Promise<string> {
    return this.loadSessionString(ownerId);
  }

  /** Re-use the same GramJS instance (lets built-in autoReconnect finish) instead of replacing the client. */
  private async wakeClient(ownerId: string, client: TelegramClient): Promise<TelegramClient> {
    try {
      if (!client.connected) {
        await client.connect();
      }
      if (await client.checkAuthorization()) {
        this.armClientGuards(client, ownerId);
        return client;
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Telegram wake failed for ${ownerId}: ${msg}`);
    }
    return this.connectFresh(ownerId, true);
  }

  private async connectFresh(ownerId: string, dropExisting = false): Promise<TelegramClient> {
    const previous = this.clients.get(ownerId);
    if (previous && dropExisting) {
      await previous.disconnect().catch(() => undefined);
      this.clients.delete(ownerId);
    } else if (previous?.connected) {
      return previous;
    }

    const sessionText = await this.loadSessionString(ownerId);
    const client = await this.createEphemeralClient(sessionText);
    let authorized: boolean;
    try {
      await client.connect();
      authorized = await client.checkAuthorization();
    } catch (error) {
      await client.disconnect().catch(() => undefined);
      await this.markSessionDeadIfFatal(ownerId, error);
      throw error;
    }

    if (!authorized) {
      await client.disconnect().catch(() => undefined);
      throw new ServiceUnavailableException('Telegram account is not connected. Complete phone login first.');
    }

    if (previous && previous !== client) {
      await previous.disconnect().catch(() => undefined);
    }
    this.armClientGuards(client, ownerId);
    this.clients.set(ownerId, client);
    if (previous !== client) {
      void this.listener.refreshOwner(ownerId).catch(() => undefined);
    }
    return client;
  }

  /**
   * Telegram has permanently killed this session (for example AUTH_KEY_DUPLICATED: the same session was
   * connected from two places at once). Retrying cannot recover it, so stop the listener loop for this
   * customer and ask for a fresh phone login. Open positions are not touched.
   */
  private async markSessionDeadIfFatal(ownerId: string, error: unknown): Promise<void> {
    const code = fatalTelegramSessionError(error);
    if (!code) return;
    this.clients.delete(ownerId);
    this.logger.warn(`Telegram session for ${ownerId} ended by Telegram (${code}); customer must log in to Telegram again.`);
    await this.links
      .findOneAndUpdate(
        { ownerId: new Types.ObjectId(ownerId), status: 'connected' },
        {
          status: 'error',
          lastError:
            code === 'AUTH_KEY_DUPLICATED'
              ? 'Telegram ended this session because it was used from two places at once. Log in to Telegram again.'
              : 'Telegram ended this session. Log in to Telegram again.',
        },
      )
      .exec()
      .catch(() => undefined);
  }

  /** GramJS update-loop ping TIMEOUTs are benign; avoid stderr noise and duplicate reconnects. */
  private armClientGuards(client: TelegramClient, ownerId: string): void {
    client._errorHandler = async (error: Error) => {
      const msg = error?.message ?? String(error);
      if (msg === 'TIMEOUT' || msg.includes('TIMEOUT')) {
        return;
      }
      this.logger.warn(`Telegram MTProto (${ownerId}): ${msg}`);
    };
  }

  private async loadSessionString(ownerId: string): Promise<string> {
    const row = await this.links.findOne({ ownerId: new Types.ObjectId(ownerId) }).exec();
    if (!row?.sessionCiphertext) return '';
    return this.crypto.decrypt({
      ciphertext: row.sessionCiphertext,
      iv: row.sessionIv,
      authTag: row.sessionAuthTag,
    });
  }
}

const FATAL_SESSION_ERRORS = ['AUTH_KEY_DUPLICATED', 'AUTH_KEY_UNREGISTERED', 'SESSION_REVOKED', 'USER_DEACTIVATED', 'USER_DEACTIVATED_BAN'] as const;

/** The Telegram error code when it means the stored session can never be used again, else null. */
export function fatalTelegramSessionError(error: unknown): string | null {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return FATAL_SESSION_ERRORS.find((code) => new RegExp(`\\b${code}\\b`).test(msg)) ?? null;
}
