import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { NotificationKind, NotificationSource } from './notification.types';
import { buildVoiceTestSpeech } from './push-voice-alert.script';
import { pushSoundProfile, type PushSoundProfile } from './notification-sounds';
import { FcmPushService } from './fcm-push.service';
import { PushVoiceService } from './push-voice.service';
import { PushDedup } from './schemas/push-dedup.schema';
import { PushDevice } from './schemas/push-device.schema';
import { PushNotificationLog } from './schemas/push-notification-log.schema';
import type { RegisterPushDeviceDto } from './dto/register-push-device.dto';
import { resolveTtsLocale } from './notification-tts.util';

export type OwnerPushMessage = {
  title: string;
  body: string;
  kind: NotificationKind;
  source?: NotificationSource;
  href?: string;
  dedupKey?: string;
  /** Edge TTS speech (Roman Marathi + English). Overrides title+body script. */
  voiceSpeech?: string;
};

@Injectable()
export class PushNotificationService {
  private readonly logger = new Logger(PushNotificationService.name);

  constructor(
    @InjectModel(PushDevice.name) private readonly devices: Model<PushDevice>,
    @InjectModel(PushDedup.name) private readonly dedup: Model<PushDedup>,
    @InjectModel(PushNotificationLog.name) private readonly feedLog: Model<PushNotificationLog>,
    private readonly fcm: FcmPushService,
    private readonly voice: PushVoiceService,
  ) {}

  async registerDevice(ownerId: string, dto: RegisterPushDeviceDto) {
    const ownerOid = new Types.ObjectId(ownerId);
    const now = new Date();
    await this.devices.updateOne(
      { ownerId: ownerOid, token: dto.token },
      {
        $set: {
          ownerId: ownerOid,
          token: dto.token,
          platform: dto.platform,
          deviceId: dto.deviceId?.trim() || undefined,
          lastSeenAt: now,
        },
      },
      { upsert: true },
    );
    return { ok: true as const };
  }

  async unregisterDevice(ownerId: string, token: string) {
    await this.devices.deleteOne({
      ownerId: new Types.ObjectId(ownerId),
      token: token.trim(),
    });
    return { ok: true as const };
  }

  async sendTestPush(
    ownerId: string,
    input?: { title?: string; body?: string; kind?: NotificationKind; soundProfile?: PushSoundProfile },
  ): Promise<{ ok: boolean; message: string; deviceCount?: number; soundProfile?: PushSoundProfile }> {
    if (!this.fcm.enabled) {
      return { ok: false, message: this.fcm.statusMessage() };
    }
    const rows = await this.devices
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .select('token')
      .lean();
    const tokens = rows.map((r) => r.token).filter(Boolean);
    if (tokens.length === 0) {
      return {
        ok: false,
        message: 'No push tokens for your account. Sign in on web/mobile and allow notifications.',
      };
    }
    const kind = input?.kind ?? 'success';
    const soundProfile =
      input?.soundProfile ?? pushSoundProfile(kind, 'telegram-signal');
    const title = (input?.title ?? 'Trade Nexus AI — test push').slice(0, 120);
    const body = (input?.body ?? 'FCM notification and voice test.').slice(0, 240);
    const speech = buildVoiceTestSpeech();
    try {
      const voiced = await this.voice.voiceUrlForSpeech(speech);
      await this.fcm.sendToTokens(tokens, {
        title,
        body,
        soundProfile,
        data: {
          kind,
          source: 'telegram-signal',
          href: '/',
          title,
          body,
          ttsText: voiced.speech,
          ...(voiced.voiceUrl ? { voiceUrl: voiced.voiceUrl } : {}),
        },
      });
      await this.recordFeedLog(
        ownerId,
        { title, body, kind, source: 'telegram-signal', href: '/' },
        `test:${Date.now()}`,
      );
      return {
        ok: true,
        deviceCount: tokens.length,
        soundProfile,
        message: `Test push sent (${soundProfile} sound) to ${tokens.length} device(s).`,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`test push failed: ${msg}`);
      return { ok: false, message: msg.slice(0, 240) };
    }
  }

  notifyOwner(ownerId: string, message: OwnerPushMessage): void {
    void this.deliverPush(ownerId, message);
  }

  private async claimDedup(ownerId: string, dedupKey: string): Promise<boolean> {
    try {
      await this.dedup.create({
        ownerId: new Types.ObjectId(ownerId),
        dedupKey: dedupKey.slice(0, 200),
      });
      return true;
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error
          ? Number((error as { code?: number }).code)
          : 0;
      if (code === 11000) return false;
      this.logger.warn(
        `push dedup store failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return true;
    }
  }

  private async recordFeedLog(ownerId: string, message: OwnerPushMessage, dedupKey?: string): Promise<void> {
    try {
      await this.feedLog.create({
        ownerId: new Types.ObjectId(ownerId),
        kind: message.kind,
        source: message.source ?? 'telegram-signal',
        title: message.title.slice(0, 160),
        body: message.body.slice(0, 280),
        href: message.href,
        dedupKey: dedupKey?.slice(0, 200),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.debug(`push feed log skipped: ${msg.slice(0, 120)}`);
    }
  }

  private async deliverPush(ownerId: string, message: OwnerPushMessage): Promise<void> {
    const key = message.dedupKey?.trim();
    if (key && !(await this.claimDedup(ownerId, key))) {
      this.logger.debug(`push dedup skip ${key} for ${ownerId}`);
      return;
    }
    await this.recordFeedLog(ownerId, message, key);

    if (!this.fcm.enabled) return;
    const soundProfile = pushSoundProfile(message.kind, message.source);
    const rows = await this.devices
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .select('token')
      .lean();
    const tokens = rows.map((r) => r.token).filter(Boolean);
    if (tokens.length === 0) {
      this.logger.debug(`push skipped for ${ownerId}: no registered devices`);
      return;
    }
    try {
      const voiced = message.voiceSpeech
        ? await this.voice.voiceUrlForSpeech(message.voiceSpeech)
        : await this.voice.voiceUrlForTitleBody(message.title, message.body);

      await this.fcm.sendToTokens(tokens, {
        title: message.title,
        body: message.body,
        soundProfile,
        data: {
          kind: message.kind,
          ...(message.source ? { source: message.source } : {}),
          ...(message.href ? { href: message.href } : {}),
          title: message.title.slice(0, 120),
          body: message.body.slice(0, 240),
          ttsText: voiced.speech.slice(0, 500),
          ttsLang: resolveTtsLocale(voiced.speech),
          ...(voiced.voiceUrl ? { voiceUrl: voiced.voiceUrl } : {}),
        },
      });
    } catch (error) {
      this.logger.warn(
        `push notify failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Owners with at least one registered FCM token. */
  async ownerIdsWithPushDevices(): Promise<string[]> {
    const rows = await this.devices.distinct('ownerId').exec();
    return rows.map((id) => String(id));
  }
}