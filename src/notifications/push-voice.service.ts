import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buildPushVoiceSpeech } from './push-voice-alert.script';
import { PushVoiceCacheService } from './push-voice-cache.service';
import { readVoiceProsodyFromEnv } from './voice-prosody.util';
import { mp3ToOpusOgg, synthesizeSpeechMp3WithFallback } from './voice-synthesis';

@Injectable()
export class PushVoiceService {
  private readonly logger = new Logger(PushVoiceService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly cache: PushVoiceCacheService,
  ) {}

  get enabled(): boolean {
    const flag = this.config.get<string>('VOICE_ALERT_ENABLED');
    if (flag === 'false' || flag === '0') return false;
    return true;
  }

  private publicBase(): string {
    const explicit =
      this.config.get<string>('VOICE_ALERT_PUBLIC_BASE')?.trim() ||
      this.config.get<string>('PUBLIC_API_BASE')?.trim();
    if (explicit) return explicit.replace(/\/$/, '');
    const port = this.config.get<number>('PORT') ?? 4000;
    return `http://127.0.0.1:${port}`;
  }

  private voiceName(): string | undefined {
    return this.config.get<string>('TTS_VOICE')?.trim() || undefined;
  }

  private fallbackVoice(): string | undefined {
    return this.config.get<string>('TTS_FALLBACK_VOICE')?.trim() || undefined;
  }

  private prosody() {
    return readVoiceProsodyFromEnv({
      TTS_RATE: this.config.get<string>('TTS_RATE'),
      TTS_PITCH: this.config.get<string>('TTS_PITCH'),
      TTS_VOLUME: this.config.get<string>('TTS_VOLUME'),
    });
  }

  private ttsEngine(): 'node' | 'python' | 'node-only' {
    const raw = this.config.get<string>('TTS_ENGINE')?.trim().toLowerCase();
    if (raw === 'python' || raw === 'node-only') return raw;
    return 'node';
  }

  private pythonCommand(): string | undefined {
    return this.config.get<string>('TTS_PYTHON')?.trim() || undefined;
  }

  /** Build Edge TTS clip and return absolute MP3 URL for FCM clients. */
  async voiceUrlForSpeech(speech: string): Promise<{ speech: string; voiceUrl?: string }> {
    const text = speech.trim().slice(0, 1500);
    if (!text) return { speech: '' };
    if (!this.enabled) return { speech: text };

    try {
      const mp3 = await synthesizeSpeechMp3WithFallback(
        text,
        this.voiceName(),
        this.fallbackVoice(),
        this.prosody(),
        {
          engine: this.ttsEngine(),
          pythonCommand: this.pythonCommand(),
          onNodeFailure: (error) => {
            this.logger.warn(
              `Node Edge TTS failed, trying python edge_tts: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        },
      );
      const id = this.cache.put(mp3);
      return { speech: text, voiceUrl: `${this.publicBase()}/notifications/voice/${id}` };
    } catch (error) {
      this.logger.warn(
        `Edge TTS skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { speech: text };
    }
  }

  async voiceUrlForTitleBody(title: string, body: string): Promise<{ speech: string; voiceUrl?: string }> {
    return this.voiceUrlForSpeech(buildPushVoiceSpeech(title, body));
  }

  /** MP3 → OGG voice note (intraday-style Telegram sendVoice). */
  async synthesizeVoiceOgg(speech: string): Promise<Buffer | null> {
    const mp3 = await this.synthesizeMp3Buffer(speech);
    if (!mp3?.length) return null;
    try {
      return await mp3ToOpusOgg(mp3);
    } catch (error) {
      this.logger.warn(
        `OGG convert skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** MP3 buffer for Telegram voice note (no FCM cache). */
  async synthesizeMp3Buffer(speech: string): Promise<Buffer | null> {
    const text = speech.trim().slice(0, 1500);
    if (!text || !this.enabled) return null;
    try {
      return await synthesizeSpeechMp3WithFallback(
        text,
        this.voiceName(),
        this.fallbackVoice(),
        this.prosody(),
        {
          engine: this.ttsEngine(),
          pythonCommand: this.pythonCommand(),
          onNodeFailure: (error) => {
            this.logger.warn(
              `Node Edge TTS failed, trying python edge_tts: ${error instanceof Error ? error.message : String(error)}`,
            );
          },
        },
      );
    } catch (error) {
      this.logger.warn(
        `Telegram voice TTS skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }
}