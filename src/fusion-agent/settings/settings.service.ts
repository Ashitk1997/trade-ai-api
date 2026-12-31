import { Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { ConfigService } from '@nestjs/config';
import { User } from '../../users/user.schema';
import { SymbolAccessService } from '../../symbols/symbol-access.service';
import { AlertSettingsDoc, AlertSettingsDocument } from './schemas/alert-settings.schema';
import { defaultAlertTimeframes, SYNC_TIMEFRAMES } from '../common/config.helpers';
import {
  normalizeAutoTradeAccountRows,
  type AutoTradeAccountVolumeInput,
} from '../../telegram-group-signals/telegram-auto-trade-targets.util';
import { fusionAiProfitProtect } from '../common/fusion-ai-profit-protect';
import type { UpdateFusionAlertSettingsDto } from './dto/update-alert-settings.dto';
import { telegramBotCanonicalChatId } from '../../telegram-group-signals/telegram-chat-id.util';

export type UpdateAlertSettingsDto = Partial<
  Pick<
    AlertSettingsDoc,
    | 'defaultAlertTimeframes'
    | 'perSymbol'
    | 'telegramEnabled'
    | 'telegramChatId'
    | 'newsTelegramChatId'
    | 'newsAlertsEnabled'
    | 'calendarAlertsEnabled'
    | 'intelCautionTelegramEnabled'
    | 'intelCautionTelegramIntervalMin'
    | 'intelCautionTelegramCooldownMin'
    | 'weightTechnical'
    | 'weightNews'
    | 'weightSocial'
    | 'learnedStrategyAlertsEnabled'
    | 'learnedStrategyMinOccurrence'
    | 'pushEnabled'
    | 'slTrail'
    | 'mt5AutoTradeEnabled'
    | 'mt5AutoTradeEveryAlert'
    | 'mt5AutoTradeAccounts'
    | 'mt5AutoTradeEntryTolerancePoints'
    | 'mt5AutoTradeOmitTakeProfit'
  >
>;

export type FusionMt5AccountDto = AutoTradeAccountVolumeInput;

export type IntelCautionTelegramRecipient = {
  ownerId: string;
  chatId: string;
  intervalMin: number;
  cooldownMin: number;
};

@Injectable()
export class SettingsService {
  constructor(
    @InjectModel(AlertSettingsDoc.name) private readonly model: Model<AlertSettingsDocument>,
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly config: ConfigService,
    @Optional() private readonly symbolAccess?: SymbolAccessService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  private validTfs(tfs: string[]): string[] {
    return tfs.filter((tf) => (SYNC_TIMEFRAMES as readonly string[]).includes(tf));
  }

  private envAlertTimeframes(): string[] {
    return this.validTfs(defaultAlertTimeframes(this.config));
  }

  deliveryChatId(telegramChatId?: string | null): string {
    const def = (this.config.get<string>('TELEGRAM_CHAT_ID') ?? '').trim();
    const raw = (telegramChatId ?? '').trim();
    if (!raw) return telegramBotCanonicalChatId(def, def);
    return telegramBotCanonicalChatId(raw, def);
  }

  async ownerDeliveryChatId(ownerId: string): Promise<string> {
    const doc = await this.getOrCreate(ownerId);
    return this.deliveryChatId(doc.telegramChatId);
  }

  /** May this account send to Telegram: allowed by the platform owner. */
  async telegramOpen(ownerId: string): Promise<boolean> {
    return (await this.rules?.telegram(ownerId)) ?? true;
  }

  async assertTelegram(ownerId: string): Promise<void> {
    await this.rules?.assertTelegram(ownerId);
  }

  newsBroadcastChatId(row: { telegramChatId?: string | null; newsTelegramChatId?: string | null }): string {
    const preferred = (row.newsTelegramChatId ?? row.telegramChatId ?? '').trim();
    return this.deliveryChatId(preferred || null);
  }

  /** Which symbols this user may see alerts and news for, and the ones switched on. */
  async symbolView(ownerId: string): Promise<{ visible: (symbol: string) => boolean; enabled: string[] }> {
    if (!this.symbolAccess) return { visible: () => true, enabled: [] };
    const [visible, access] = await Promise.all([this.symbolAccess.visibleTo(ownerId), this.symbolAccess.forUser(ownerId)]);
    return { visible, enabled: access.enabled };
  }

  /**
   * Distinct Telegram chats for a fusion news/calendar broadcast, each with the symbols to show there.
   * `symbolsFor` returns what one user may see of the item, or null to skip that user. A chat shared by
   * several users gets what any of them may see.
   */
  async listTelegramBroadcastChats(
    kind: 'news' | 'calendar',
    symbolsFor: (view: { visible: (symbol: string) => boolean; enabled: string[] }) => string[] | null,
  ): Promise<Array<{ chatId: string; symbols: string[] }>> {
    const toggleKey = kind === 'news' ? 'newsAlertsEnabled' : 'calendarAlertsEnabled';
    const rows = await this.model
      .find({ telegramEnabled: { $ne: false }, [toggleKey]: { $ne: false } })
      .select({ ownerId: 1, telegramChatId: 1, newsTelegramChatId: 1 })
      .lean();
    const chats = new Map<string, Set<string>>();
    let anyChat = false;
    for (const row of rows) {
      const chat = this.newsBroadcastChatId(row);
      if (!chat || !(await this.telegramOpen(row.ownerId))) continue;
      anyChat = true;
      const symbols = symbolsFor(await this.symbolView(row.ownerId));
      if (!symbols) continue;
      const set = chats.get(chat) ?? new Set<string>();
      for (const symbol of symbols) set.add(symbol);
      chats.set(chat, set);
    }
    const fallback = this.deliveryChatId();
    if (!anyChat && fallback) {
      const symbols = symbolsFor({ visible: () => true, enabled: [] });
      if (symbols) chats.set(fallback, new Set(symbols));
    }
    return [...chats].map(([chatId, symbols]) => ({ chatId, symbols: [...symbols] }));
  }

  /** Upgrade users still on factory-only 5m to env multi-TF defaults (one-time pattern). */
  private async applyLegacyDefaultTimeframes(doc: AlertSettingsDocument): Promise<void> {
    const envTfs = this.envAlertTimeframes();
    if (envTfs.length <= 1) return;
    const cur = doc.defaultAlertTimeframes ?? [];
    const legacyOnly5m = cur.length === 1 && cur[0] === '5m';
    if (!legacyOnly5m) return;
    doc.defaultAlertTimeframes = envTfs;
    await doc.save();
  }

  async getOrCreate(ownerId: string): Promise<AlertSettingsDocument> {
    const envTfs = this.envAlertTimeframes();
    let doc = await this.model.findOne({ ownerId });
    if (!doc) {
      doc = await this.model.create({
        ownerId,
        pushEnabled: true,
        telegramEnabled: true,
        defaultAlertTimeframes: envTfs.length ? envTfs : ['5m', '15m', '1h', '4h'],
        weightTechnical: Number(
          this.config.get('FUSION_AGENT_WEIGHT_TECH') ?? this.config.get('SENTIMENT_WEIGHT_TECH') ?? 0.5,
        ),
        weightNews: Number(this.config.get('FUSION_AGENT_WEIGHT_NEWS') ?? this.config.get('SENTIMENT_WEIGHT_NEWS') ?? 0.3),
        weightSocial: Number(
          this.config.get('FUSION_AGENT_WEIGHT_SOCIAL') ?? this.config.get('SENTIMENT_WEIGHT_SOCIAL') ?? 0.2,
        ),
      });
      return doc;
    }
    await this.applyLegacyDefaultTimeframes(doc);
    return doc;
  }

  async listScanOwners(): Promise<string[]> {
    const ids = new Set<string>();
    const rows = await this.model
      .find({ $or: [{ pushEnabled: { $ne: false } }, { telegramEnabled: { $ne: false } }] })
      .select('ownerId')
      .lean();
    for (const row of rows) ids.add(row.ownerId);

    if (this.config.get('FUSION_AGENT_SCAN_ALL_USERS') !== 'false') {
      const accounts = await this.users.find({ suspended: { $ne: true } }).select('_id').lean();
      for (const user of accounts) {
        const ownerId = String(user._id);
        if (!ids.has(ownerId)) {
          await this.getOrCreate(ownerId);
          ids.add(ownerId);
        }
      }
    }

    return [...ids];
  }

  private clampIntelIntervalMin(v: number): number {
    return Math.min(60, Math.max(2, Math.floor(v)));
  }

  private clampIntelCooldownMin(v: number): number {
    return Math.min(120, Math.max(5, Math.floor(v)));
  }

  /** Per-user INTEL caution Telegram (Fusion settings, not .env). */
  async listIntelCautionTelegramRecipients(): Promise<IntelCautionTelegramRecipient[]> {
    const rows = await this.model
      .find({
        telegramEnabled: { $ne: false },
        intelCautionTelegramEnabled: { $ne: false },
      })
      .select({
        ownerId: 1,
        telegramChatId: 1,
        newsTelegramChatId: 1,
        intelCautionTelegramIntervalMin: 1,
        intelCautionTelegramCooldownMin: 1,
      })
      .lean();
    const out: IntelCautionTelegramRecipient[] = [];
    for (const row of rows) {
      const chat = this.newsBroadcastChatId(row);
      if (!chat || !(await this.telegramOpen(row.ownerId))) continue;
      out.push({
        ownerId: row.ownerId,
        chatId: chat,
        intervalMin: this.clampIntelIntervalMin(Number(row.intelCautionTelegramIntervalMin ?? 5)),
        cooldownMin: this.clampIntelCooldownMin(Number(row.intelCautionTelegramCooldownMin ?? 15)),
      });
    }
    return out;
  }

  async update(ownerId: string, dto: UpdateAlertSettingsDto | UpdateFusionAlertSettingsDto): Promise<AlertSettingsDocument> {
    const doc = await this.getOrCreate(ownerId);
    await this.rules?.assertChat(ownerId, dto.telegramChatId, doc.telegramChatId);
    await this.rules?.assertChat(ownerId, dto.newsTelegramChatId, doc.newsTelegramChatId);
    if (dto.defaultAlertTimeframes?.length) {
      doc.defaultAlertTimeframes = this.validTfs(dto.defaultAlertTimeframes);
    }
    if (dto.perSymbol) doc.perSymbol = dto.perSymbol;
    if (dto.telegramEnabled != null) doc.telegramEnabled = dto.telegramEnabled;
    if (dto.telegramChatId !== undefined) {
      const trimmed = String(dto.telegramChatId ?? '').trim();
      if (trimmed) doc.telegramChatId = trimmed;
      else doc.telegramChatId = undefined;
    }
    if (dto.newsTelegramChatId !== undefined) {
      const trimmed = String(dto.newsTelegramChatId ?? '').trim();
      if (trimmed) doc.newsTelegramChatId = trimmed;
      else doc.newsTelegramChatId = undefined;
    }
    if (dto.newsAlertsEnabled != null) doc.newsAlertsEnabled = dto.newsAlertsEnabled;
    if (dto.calendarAlertsEnabled != null) doc.calendarAlertsEnabled = dto.calendarAlertsEnabled;
    if (dto.intelCautionTelegramEnabled != null) {
      doc.intelCautionTelegramEnabled = dto.intelCautionTelegramEnabled;
    }
    if (dto.intelCautionTelegramIntervalMin != null) {
      doc.intelCautionTelegramIntervalMin = this.clampIntelIntervalMin(dto.intelCautionTelegramIntervalMin);
    }
    if (dto.intelCautionTelegramCooldownMin != null) {
      doc.intelCautionTelegramCooldownMin = this.clampIntelCooldownMin(dto.intelCautionTelegramCooldownMin);
    }
    if (dto.weightTechnical != null) doc.weightTechnical = dto.weightTechnical;
    if (dto.weightNews != null) doc.weightNews = dto.weightNews;
    if (dto.weightSocial != null) doc.weightSocial = dto.weightSocial;
    if (dto.learnedStrategyAlertsEnabled != null) doc.learnedStrategyAlertsEnabled = dto.learnedStrategyAlertsEnabled;
    if (dto.learnedStrategyMinOccurrence != null) {
      doc.learnedStrategyMinOccurrence = Math.max(1, Math.floor(dto.learnedStrategyMinOccurrence));
    }
    if (dto.pushEnabled != null) doc.pushEnabled = dto.pushEnabled;
    if (dto.slTrail != null) doc.slTrail = dto.slTrail;
    if (dto.mt5AutoTradeEveryAlert != null) doc.mt5AutoTradeEveryAlert = dto.mt5AutoTradeEveryAlert;
    if (dto.mt5AutoTradeEnabled != null) doc.mt5AutoTradeEnabled = dto.mt5AutoTradeEnabled;
    if (dto.mt5AutoTradeEntryTolerancePoints != null) {
      doc.mt5AutoTradeEntryTolerancePoints = Math.min(50, Math.max(0, dto.mt5AutoTradeEntryTolerancePoints));
    }
    if (dto.mt5AutoTradeOmitTakeProfit != null) doc.mt5AutoTradeOmitTakeProfit = dto.mt5AutoTradeOmitTakeProfit;
    if (dto.mt5AutoTradeAccounts !== undefined) {
      const rows = Array.isArray(dto.mt5AutoTradeAccounts) ? dto.mt5AutoTradeAccounts : [];
      const withPp: AutoTradeAccountVolumeInput[] = [];
      const off = new Set<string>();
      for (const row of rows as Array<{ accountId?: string; volume: number; profitProtect?: Record<string, unknown> }>) {
        const accountId = String(row.accountId ?? '').trim();
        if (!accountId) continue;
        const pp = row.profitProtect ?? doc.mt5AutoTradeAccounts?.find((one) => String(one.accountId) === accountId)?.profitProtect;
        const profitProtect = fusionAiProfitProtect(pp as Parameters<typeof fusionAiProfitProtect>[0]);
        if (!profitProtect.enabled) off.add(accountId);
        // Saved as on, then marked off below: the shared code drops the numbers of a protection that is off.
        withPp.push({ accountId, volume: row.volume, profitProtect: { ...profitProtect, enabled: true } });
      }
      if (withPp.length > 0) {
        doc.mt5AutoTradeAccounts = normalizeAutoTradeAccountRows(withPp, doc.mt5AutoTradeAccounts).map((row) => (
          off.has(String(row.accountId)) ? { ...row, profitProtect: { ...row.profitProtect!, enabled: false } } : row
        )) as AlertSettingsDoc['mt5AutoTradeAccounts'];
      } else if (dto.mt5AutoTradeEnabled === false) {
        doc.mt5AutoTradeAccounts = [];
      }
    }
    await doc.save();
    return doc;
  }

  effectiveAlertTimeframes(symbol: string, doc: AlertSettingsDoc): string[] {
    const per = doc.perSymbol?.[symbol];
    if (per?.length) return this.validTfs(per);
    if (doc.defaultAlertTimeframes?.length) return this.validTfs(doc.defaultAlertTimeframes);
    return this.envAlertTimeframes().length ? this.envAlertTimeframes() : ['5m', '15m', '1h', '4h'];
  }
}