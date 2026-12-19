import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { decrypt, encrypt, indiaEncryptionKey } from '../common/encryption';
import { INDIA_CONNECTION } from '../india-database.module';

/** A broker as the owner set it up in the owner console: on or off, and its API keys (encrypted). */
@Schema({ collection: 'broker_settings', timestamps: true })
export class BrokerSetting {
  @Prop({ required: true }) brokerId!: string;
  @Prop({ required: true }) enabled!: boolean;
  /** JSON of { key: value }, encrypted with INDIA_ENCRYPTION_KEY. Empty when no key was saved. */
  @Prop({ default: '' }) keysCipher!: string;
}
export const BrokerSettingSchema = SchemaFactory.createForClass(BrokerSetting);
BrokerSettingSchema.index({ brokerId: 1 }, { unique: true });

/** The API and the India worker both read these; the worker sees a change within this time. */
const RELOAD_MS = 30_000;

interface Loaded {
  enabled: boolean;
  keys: Record<string, string>;
}

/**
 * Broker keys come from the owner console. The adapters read them without waiting, from memory: the list is loaded at
 * start and every 30 seconds, and at once in the process that saved a change.
 */
@Injectable()
export class BrokerSettingsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BrokerSettingsService.name);
  private loaded = new Map<string, Loaded>();
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectModel(BrokerSetting.name, INDIA_CONNECTION) private readonly settings: Model<BrokerSetting>,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit() {
    await this.reload().catch((error: unknown) => this.logger.warn(`Broker settings not loaded: ${String(error)}`));
    this.timer = setInterval(() => void this.reload().catch(() => undefined), RELOAD_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async reload(): Promise<void> {
    const rows = await this.settings.find().lean().exec();
    const next = new Map<string, Loaded>();
    for (const row of rows) next.set(row.brokerId, { enabled: row.enabled, keys: this.open(row.brokerId, row.keysCipher) });
    this.loaded = next;
  }

  /** null: the owner never saved this broker, so its default applies. */
  enabled(brokerId: string): boolean | null {
    return this.loaded.get(brokerId)?.enabled ?? null;
  }

  /** A saved key, else the same key from .env (`envName`), else ''. */
  key(brokerId: string, key: string, envName?: string): string {
    const saved = this.loaded.get(brokerId)?.keys[key]?.trim();
    if (saved) return saved;
    return envName ? this.config.get<string>(envName)?.trim() ?? '' : '';
  }

  /** Which keys are saved. Values are never returned. */
  savedKeys(brokerId: string): string[] {
    return Object.entries(this.loaded.get(brokerId)?.keys ?? {}).filter(([, value]) => value).map(([key]) => key);
  }

  /** A key left out keeps its saved value; an empty string removes it. */
  async save(brokerId: string, enabled: boolean | undefined, keys: Record<string, string> | undefined, defaultEnabled: boolean) {
    await this.reload();
    const current = this.loaded.get(brokerId);
    const merged = { ...(current?.keys ?? {}) };
    for (const [key, value] of Object.entries(keys ?? {})) {
      if (value.trim()) merged[key] = value.trim();
      else delete merged[key];
    }
    const keysCipher = Object.keys(merged).length ? encrypt(JSON.stringify(merged), indiaEncryptionKey(this.config)) : '';
    const on = enabled ?? current?.enabled ?? defaultEnabled;
    await this.settings.updateOne({ brokerId }, { $set: { enabled: on, keysCipher } }, { upsert: true }).exec();
    this.loaded.set(brokerId, { enabled: on, keys: merged });
  }

  private open(brokerId: string, cipher: string): Record<string, string> {
    if (!cipher) return {};
    try {
      return JSON.parse(decrypt(cipher, indiaEncryptionKey(this.config))) as Record<string, string>;
    } catch (error) {
      // A changed INDIA_ENCRYPTION_KEY: the keys must be entered again.
      this.logger.error(`Keys of broker ${brokerId} cannot be read: ${String(error)}`);
      return {};
    }
  }
}
