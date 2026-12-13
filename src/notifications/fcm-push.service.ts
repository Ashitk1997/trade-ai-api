import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Messaging } from 'firebase-admin/messaging';
import {
  PUSH_CHANNEL_IDS,
  PUSH_SOUND_FILES,
  type PushSoundProfile,
} from './notification-sounds';
import { readFirebaseCredentialJson } from './firebase-credential.util';
import { resolveTtsLocale } from './notification-tts.util';

type SendPayload = {
  title: string;
  body: string;
  soundProfile: PushSoundProfile;
  data?: Record<string, string>;
};

@Injectable()
export class FcmPushService implements OnModuleInit {
  private readonly logger = new Logger(FcmPushService.name);
  private messaging: Messaging | null = null;
  private initError = '';

  constructor(private readonly config: ConfigService) {}

  onModuleInit() {
    void this.initFirebase();
  }

  get enabled(): boolean {
    return Boolean(this.messaging);
  }

  /** Human-readable reason when push test returns FCM not configured. */
  statusMessage(): string {
    if (this.messaging) return 'FCM active.';
    if (this.initError) return this.initError;
    const path = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT_PATH')?.trim();
    const json = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT_JSON')?.trim();
    if (!path && !json) {
      return 'FCM not configured — set FIREBASE_SERVICE_ACCOUNT_PATH or FIREBASE_SERVICE_ACCOUNT_JSON in API .env.';
    }
    return 'FCM failed to start — check pm2 logs trade-ai-api for "FCM init failed".';
  }

  private async initFirebase() {
    this.initError = '';
    const inline = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT_JSON');
    const filePath = this.config.get<string>('FIREBASE_SERVICE_ACCOUNT_PATH');
    try {
      const jsonRaw = readFirebaseCredentialJson(inline, filePath);
      const admin = await import('firebase-admin');
      if (admin.default.apps.length > 0) {
        this.messaging = admin.default.messaging();
        return;
      }
      const cred = JSON.parse(jsonRaw) as Record<string, unknown>;
      admin.default.initializeApp({
        credential: admin.default.credential.cert(cred as Record<string, string>),
      });
      this.messaging = admin.default.messaging();
      this.logger.log('FCM initialized.');
    } catch (error) {
      this.initError = error instanceof Error ? error.message : String(error);
      this.logger.error(`FCM init failed: ${this.initError}`);
      this.messaging = null;
    }
  }

  async sendToTokens(tokens: string[], payload: SendPayload): Promise<void> {
    if (!this.messaging || tokens.length === 0) return;
    const sound = PUSH_SOUND_FILES[payload.soundProfile];
    const channelId = PUSH_CHANNEL_IDS[payload.soundProfile];
    const merged =
      payload.data?.ttsText?.trim() ||
      [payload.title, payload.body].filter(Boolean).join('. ').slice(0, 500);
    const ttsLang =
      payload.data?.ttsLang === 'mr-IN' || payload.data?.ttsLang === 'en-IN'
        ? payload.data.ttsLang
        : resolveTtsLocale(merged);
    const data: Record<string, string> = {
      soundProfile: payload.soundProfile,
      soundFile: sound.file,
      title: payload.title.slice(0, 120),
      body: payload.body.slice(0, 240),
      ttsText: merged.slice(0, 500),
      ttsLang,
      ...(payload.data ?? {}),
    };

    const response = await this.messaging.sendEachForMulticast({
      tokens,
      notification: {
        title: payload.title.slice(0, 120),
        body: payload.body.slice(0, 240),
      },
      data,
      android: {
        priority: 'high',
        notification: {
          channelId,
          sound: sound.android,
          defaultVibrateTimings: true,
          priority: 'high' as const,
        },
      },
      apns: {
        payload: {
          aps: {
            sound: sound.file,
            badge: 1,
          },
        },
      },
      webpush: {
        notification: {
          icon: '/pwa-192.png',
        },
        fcmOptions: {
          link: payload.data?.href ?? '/',
        },
      },
    });

    if (response.failureCount > 0) {
      const codes = response.responses
        .filter((r) => !r.success)
        .map((r) => r.error?.code)
        .filter(Boolean)
        .slice(0, 3);
      this.logger.warn(`FCM partial failure: ${response.failureCount}/${tokens.length} (${codes.join(', ')})`);
    }
  }
}