import { BadRequestException, forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { normalizeTelegramPhoneNumber } from './normalize-telegram-phone.util';
import { Api } from 'telegram/tl';
import { TelegramClient } from 'telegram';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CredentialEncryptionService } from '../brokers/credential-encryption.service';
import { TelegramMtprotoClientService } from './telegram-mtproto-client.service';
import { TelegramGroupListenerService } from './telegram-group-listener.service';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';

type PendingLogin = {
  client: TelegramClient;
  phoneNumber: string;
  phoneCodeHash: string;
};

@Injectable()
export class TelegramAuthService {
  private readonly logger = new Logger(TelegramAuthService.name);
  private readonly pending = new Map<string, PendingLogin>();

  constructor(
    private readonly mtproto: TelegramMtprotoClientService,
    private readonly crypto: CredentialEncryptionService,
    @Inject(forwardRef(() => TelegramGroupListenerService))
    private readonly listener: TelegramGroupListenerService,
    @InjectModel(TelegramUserLink.name)
    private readonly links: Model<TelegramUserLink>,
  ) {}

  async startConnect(ownerId: string, phoneNumber: string) {
    let normalized: string;
    try {
      normalized = normalizeTelegramPhoneNumber(phoneNumber);
    } catch {
      throw new BadRequestException(
        'Invalid phone number. Use international format with country code, e.g. +919876543210.',
      );
    }

    const client = await this.mtproto.createEphemeralClient();
    await client.connect();

    let sent: Api.auth.TypeSentCode;
    try {
      sent = await client.invoke(
        new Api.auth.SendCode({
          phoneNumber: normalized,
          apiId: this.mtproto.apiId(),
          apiHash: this.mtproto.apiHash(),
          settings: new Api.CodeSettings({}),
        }),
      );
    } catch (error) {
      await client.disconnect().catch(() => undefined);
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('PHONE_NUMBER_INVALID')) {
        throw new BadRequestException(
          'Telegram rejected this phone number. Enter the same number as in the Telegram app, with + and country code (e.g. +919876543210).',
        );
      }
      if (msg.includes('PHONE_NUMBER_FLOOD')) {
        throw new BadRequestException('Too many OTP attempts. Wait a few minutes and try again.');
      }
      this.logger.warn(`Telegram SendCode failed: ${msg}`);
      throw new BadRequestException('Could not send Telegram OTP. Check the phone number and try again.');
    }

    if (!(sent instanceof Api.auth.SentCode)) {
      await client.disconnect().catch(() => undefined);
      throw new BadRequestException('Telegram did not return a login code challenge.');
    }

    this.pending.set(ownerId, {
      client,
      phoneNumber: normalized,
      phoneCodeHash: sent.phoneCodeHash,
    });

    const masked = normalized.length > 4
      ? `${normalized.slice(0, 2)}***${normalized.slice(-2)}`
      : '***';

    const emptySession = this.crypto.encrypt('');
    await this.links.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId) },
      {
        ownerId: new Types.ObjectId(ownerId),
        phoneNumberMasked: masked,
        status: 'awaiting_code',
        sessionCiphertext: emptySession.ciphertext,
        sessionIv: emptySession.iv,
        sessionAuthTag: emptySession.authTag,
      },
      { upsert: true },
    ).exec();

    return { ok: true, status: 'awaiting_code' as const, phoneNumberMasked: masked };
  }

  async verifyCode(ownerId: string, code: string) {
    const pending = this.pending.get(ownerId);
    if (!pending) throw new BadRequestException('Start connect with phone number first.');

    try {
      const result = await pending.client.invoke(
        new Api.auth.SignIn({
          phoneNumber: pending.phoneNumber,
          phoneCodeHash: pending.phoneCodeHash,
          phoneCode: code.trim(),
        }),
      );
      if (result instanceof Api.auth.AuthorizationSignUpRequired) {
        throw new BadRequestException('This phone needs Telegram sign-up; use the official app first.');
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('SESSION_PASSWORD_NEEDED')) {
        await this.links.findOneAndUpdate(
          { ownerId: new Types.ObjectId(ownerId) },
          { status: 'awaiting_password' },
        ).exec();
        return { ok: true, status: 'awaiting_password' as const };
      }
      throw error;
    }

    await this.mtproto.persistSession(ownerId, pending.client, pending.phoneNumber);
    this.pending.delete(ownerId);
    await this.listener.refreshOwner(ownerId);
    return { ok: true, status: 'connected' as const };
  }

  async verifyPassword(ownerId: string, password: string) {
    const pending = this.pending.get(ownerId);
    if (!pending) throw new BadRequestException('No pending Telegram login.');

    const { computeCheck } = await import('telegram/Password');
    const passwordInfo = await pending.client.invoke(new Api.account.GetPassword());
    const check = await computeCheck(passwordInfo, password);
    const auth = await pending.client.invoke(new Api.auth.CheckPassword({ password: check }));
    if (!(auth instanceof Api.auth.Authorization)) {
      throw new BadRequestException('2FA password was rejected.');
    }

    await this.mtproto.persistSession(ownerId, pending.client, pending.phoneNumber);
    this.pending.delete(ownerId);
    await this.listener.refreshOwner(ownerId);
    return { ok: true, status: 'connected' as const };
  }

  async disconnect(ownerId: string) {
    this.pending.delete(ownerId);
    await this.mtproto.disconnect(ownerId);
    return { ok: true, status: 'disconnected' as const };
  }
}