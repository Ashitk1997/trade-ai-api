import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { FusionService, SymbolFusionResult } from '../sentiment/fusion.service';
import type { MarketBiasSummary } from '../sentiment/market-bias.util';
import { fusionStrategyDisplayName } from '../common/strategy-display.util';
import { FusionAlertMt5Service } from './fusion-alert-mt5.service';
import type { AlertSettingsDocument } from '../settings/schemas/alert-settings.schema';
import { AlertEvent } from './schemas/alert-event.schema';
import { TelegramService } from './telegram.service';
import { SettingsService } from '../settings/settings.service';
import { defaultSymbols } from '../common/config.helpers';
import { shouldSkipSymbolAlerts } from '../common/market-hours';
import { tfMs } from '../market-data/journal-candles.util';
import { AlertFilter, alertFilterQuery } from './alert-result.util';
import { AlertOutcomeService } from './alert-outcome.service';
import { PushNotificationService } from '../../notifications/push-notification.service';
import { FusionDirectionService } from '../direction/fusion-direction.service';

/** After a day another account's alert is sent again, even when the first signal is still on. */
const SHARED_ALERT_MS = 86_400_000;

@Injectable()
export class AlertsService implements OnModuleInit {
  private readonly logger = new Logger(AlertsService.name);
  private lastPipelineRun: Date | null = null;
  private lastPipelineCreated = 0;
  private readonly lastMarketBiasByOwner = new Map<string, MarketBiasSummary>();
  /** By Telegram group: accounts that share one get the market bias once. */
  private readonly lastBiasTelegramAt = new Map<string, number>();

  constructor(
    @InjectModel(AlertEvent.name) private readonly alertModel: Model<AlertEvent>,
    private readonly fusion: FusionService,
    private readonly telegram: TelegramService,
    private readonly settings: SettingsService,
    private readonly push: PushNotificationService,
    private readonly config: ConfigService,
    private readonly outcomes: AlertOutcomeService,
    private readonly fusionMt5: FusionAlertMt5Service,
    @Optional() private readonly directions?: FusionDirectionService,
  ) {}

  /** One current row per owner + symbol + timeframe + side; earlier signals are archived under another key. */
  dedupeKey(r: SymbolFusionResult): string {
    return `${r.symbol}:${r.timeframe}:${r.decision}`;
  }

  async onModuleInit(): Promise<void> {
    try {
      const removed = await this.cleanupDuplicates();
      if (removed > 0) {
        this.logger.log(`Removed ${removed} duplicate alert(s) on startup`);
      }
    } catch (e) {
      this.logger.warn(`Duplicate alert cleanup skipped: ${(e as Error).message}`);
    }
  }

  /**
   * Keep the newest current alert per owner+symbol+timeframe+decision; align dedupeKey; drop extras.
   * Archived alerts are real earlier signals, never duplicates.
   */
  async cleanupDuplicates(): Promise<number> {
    const groups = await this.alertModel.aggregate<{ docs: { id: unknown; createdAt: Date }[] }>([
      { $match: { archivedAt: null } },
      {
        $group: {
          _id: { ownerId: '$ownerId', symbol: '$symbol', timeframe: '$timeframe', decision: '$decision' },
          docs: { $push: { id: '$_id', createdAt: '$createdAt' } },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ]);

    const idsToDelete: unknown[] = [];
    for (const g of groups) {
      const sorted = [...g.docs].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
      for (let i = 1; i < sorted.length; i++) idsToDelete.push(sorted[i].id);
    }

    if (idsToDelete.length) {
      await this.alertModel.deleteMany({ _id: { $in: idsToDelete } });
    }

    const survivors = await this.alertModel
      .find({ archivedAt: null })
      .select('symbol timeframe decision dedupeKey')
      .lean();
    for (const doc of survivors) {
      const expected = `${doc.symbol}:${doc.timeframe}:${doc.decision}`;
      if (doc.dedupeKey !== expected) {
        await this.alertModel.updateOne({ _id: doc._id }, { $set: { dedupeKey: expected } });
      }
    }

    return idsToDelete.length;
  }

  async deleteAll(ownerId: string): Promise<number> {
    const r = await this.alertModel.deleteMany({ ownerId });
    const n = r.deletedCount ?? 0;
    this.logger.log(`Deleted all alerts: count=${n}`);
    return n;
  }

  async list(ownerId: string, limit = 50, symbol?: string, filter: AlertFilter = {}) {
    // Not awaited: for fresh alerts it can load candle history from the broker, which took longer than the page waits.
    // The page reads the list again every 30 seconds.
    void this.outcomes.refreshTradeOutcomes(Math.min(limit, 50)).catch((e) =>
      this.logger.warn(`Alert outcome refresh skipped: ${(e as Error).message}`));

    // Alerts of switched-off symbols stay stored and show again when the symbol is turned back on.
    const { visible } = await this.settings.symbolView(ownerId);
    const stored = symbol ? [symbol.toUpperCase()] : ((await this.alertModel.distinct('symbol', { ownerId })) as string[]);
    const match = { ownerId, symbol: { $in: stored.filter(visible) }, ...alertFilterQuery(filter) };

    return this.alertModel.find(match).sort({ createdAt: -1 }).limit(limit).lean();
  }

  /** Fields that may change every scan (never overwrite frozen entry/SL/TP on existing alerts). */
  private buildMutableFields(ownerId: string, result: SymbolFusionResult, pulseMarket: string, key: string) {
    return {
      ownerId,
      symbol: result.symbol,
      timeframe: result.timeframe,
      decision: result.decision,
      dedupeKey: key,
      finalScore: result.finalScore,
      technicalScore: result.technicalScore,
      newsScore: result.newsScore,
      socialScore: result.socialScore,
      pulseSummary: result.pulseSummary,
      marketPulse: pulseMarket,
      geminiExplain: result.geminiExplain,
      learnedStrategy: result.learnedStrategy,
      learnedStrategyCount: result.learnedStrategyCount,
      learnedStrategyNote: result.learnedStrategyNote,
      signalStrategy: result.signalStrategy,
      signalStrategySource: result.signalStrategySource,
      newsItems: result.newsItems.map(n => ({ title: n.title, url: n.url, sentiment: n.sentiment })),
      socialDetail: result.socialDetail,
    };
  }

  private buildAlertFields(ownerId: string, result: SymbolFusionResult, pulseMarket: string, key: string) {
    return {
      ...this.buildMutableFields(ownerId, result, pulseMarket, key),
      entry: result.entry,
      sl: result.sl,
      tp1: result.tp1,
      tp2: result.tp2,
      tp3: result.tp3,
    };
  }

  private levelSnapshot(result: SymbolFusionResult) {
    const at = new Date();
    return {
      signalAt: at,
      signalEntry: result.entry,
      signalSl: result.sl,
      signalTp1: result.tp1,
      signalTp2: result.tp2,
      signalTp3: result.tp3,
    };
  }

  private notifyNewAlert(ownerId: string, alertId: string, result: SymbolFusionResult, bias?: MarketBiasSummary): void {
    if (result.decision === 'WAIT') return;
    const strat = fusionStrategyDisplayName(result);
    const title = strat
      ? `${result.signalStrategySource === 'journal' ? 'Strategy: ' : ''}${strat} · ${result.symbol} ${result.decision}`
      : `Fusion · ${result.symbol} ${result.decision}`;
    const pulseBit = bias ? `${bias.marketPulse} · ` : '';
    const body = pulseBit + (result.pulseSummary?.slice(0, 150) || `${result.timeframe} fusion signal`);
    this.push.notifyOwner(ownerId, {
      title,
      body,
      kind: result.decision === 'BUY' ? 'success' : 'warn',
      source: 'fusion-agent',
      href: '/fusion-agent',
      // One push per alert document. The push dedup store keeps keys for 14 days, so a key without the
      // alert id silenced every later signal with the same symbol, timeframe and side for two weeks.
      dedupKey: `fusion-agent:${ownerId}:${result.symbol}:${result.timeframe}:${result.decision}:${alertId}`,
    });
  }

  private async runFusionMt5(
    ownerId: string,
    alertId: string,
    result: SymbolFusionResult,
    settings: AlertSettingsDocument,
  ): Promise<void> {
    try {
      await this.fusionMt5.maybeExecuteNewAlert(ownerId, alertId, result, settings);
    } catch (e) {
      this.logger.warn(`Fusion MT5 failed: ${(e as Error).message}`);
    }
  }

  /** Marks stored BUY/SELL alerts as ended when this scan no longer shows that side. Keeps the first end time. */
  private async endLeftSignals(ownerId: string, results: SymbolFusionResult[], now: Date): Promise<void> {
    const keys = results.flatMap((r) =>
      (['BUY', 'SELL'] as const)
        .filter((side) => side !== r.decision)
        .map((side) => this.dedupeKey({ ...r, decision: side })),
    );
    if (!keys.length) return;
    await this.alertModel.updateMany(
      { ownerId, dedupeKey: { $in: keys }, signalEndedAt: null },
      { $set: { signalEndedAt: now } },
    );
  }

  /**
   * A switched-off symbol is no longer scanned: end its open signals, so that turning it on again later
   * gives a new alert instead of continuing the old one.
   */
  private async endHiddenSignals(ownerId: string, now: Date): Promise<void> {
    const { visible } = await this.settings.symbolView(ownerId);
    const hidden = defaultSymbols(this.config).filter((symbol) => !visible(symbol));
    if (!hidden.length) return;
    await this.alertModel.updateMany(
      { ownerId, symbol: { $in: hidden }, archivedAt: null, signalEndedAt: null },
      { $set: { signalEndedAt: now } },
    );
  }

  /**
   * The signal is on again and a row exists. Away for at least one candle of its timeframe: archive the old
   * row so a new alert is created (true). Shorter: score flicker or a brief data gap, same signal (false).
   */
  private async archiveIfReturned(
    existing: { _id: unknown; signalEndedAt?: Date },
    key: string,
    timeframe: string,
    now: Date,
  ): Promise<boolean> {
    if (!existing.signalEndedAt) return false;
    if (now.getTime() - new Date(existing.signalEndedAt).getTime() < tfMs(timeframe, 1)) {
      await this.alertModel.updateOne({ _id: existing._id }, { $unset: { signalEndedAt: 1 } });
      return false;
    }
    await this.alertModel.updateOne(
      { _id: existing._id, dedupeKey: key },
      { $set: { dedupeKey: `${key}:${String(existing._id)}`, archivedAt: now } },
    );
    return true;
  }

  /**
   * Sends an alert once to each group. Accounts without a group of their own share the server's default one: there the
   * first account's alert counts for all, as long as its signal is on.
   */
  private async sendToTelegram(
    ownerId: string, alertId: unknown, result: SymbolFusionResult, marketPulse: string, bias: MarketBiasSummary, chatId?: string,
  ): Promise<void> {
    const chat = this.telegram.resolveChatId(chatId);
    const now = Date.now();
    const first = chat ? await this.alertModel
      .findOne({
        ownerId: { $ne: ownerId },
        symbol: result.symbol,
        dedupeKey: this.dedupeKey(result),
        telegramChatId: chat,
        telegramRepeat: { $ne: true },
        telegramSentAt: { $gte: new Date(now - SHARED_ALERT_MS) },
        $or: [{ signalEndedAt: null }, { signalEndedAt: { $gt: new Date(now - tfMs(result.timeframe, 1)) } }],
      })
      .select('telegramSentAt telegramMessageId')
      .lean() : null;
    if (first) {
      await this.alertModel.updateOne({ _id: alertId }, {
        $set: {
          telegramSentAt: first.telegramSentAt, telegramMessageId: first.telegramMessageId, telegramChatId: chat, telegramRepeat: true,
        },
      });
      return;
    }
    const messageId = await this.telegram.sendAlert(result, marketPulse, bias, chatId);
    if (messageId == null) return;
    await this.alertModel.updateOne(
      { _id: alertId }, { $set: { telegramSentAt: new Date(), telegramMessageId: messageId, telegramChatId: chat } },
    );
  }

  getLastMarketBias(ownerId: string): MarketBiasSummary | null {
    return this.lastMarketBiasByOwner.get(ownerId) ?? null;
  }

  private async maybeSendMarketBiasTelegram(ownerId: string, bias: MarketBiasSummary, created: number): Promise<void> {
    const settings = await this.settings.getOrCreate(ownerId);
    if (!settings.telegramEnabled || !(await this.settings.telegramOpen(ownerId))) return;
    const chatId = settings.telegramChatId;
    if (created > 0) return;
    const now = Date.now();
    const group = this.telegram.resolveChatId(chatId);
    const last = this.lastBiasTelegramAt.get(group) ?? 0;
    if (now - last < 15 * 60_000) return;
    this.lastBiasTelegramAt.set(group, now);
    await this.telegram.sendMarketBias(bias, chatId);
  }

  async runPipelineForOwner(
    ownerId: string,
  ): Promise<{ created: number; marketPulse: string; marketBias: MarketBiasSummary }> {
    const pulse = await this.fusion.evaluateMarket(ownerId);
    // Loss-guard AI re-entry (position workers) reads the latest direction from the database.
    await this.directions?.record(ownerId, pulse.symbols);
    const bias = pulse.bias!;
    this.lastMarketBiasByOwner.set(ownerId, bias);
    const settings = await this.settings.getOrCreate(ownerId);
    const toTelegram = settings.telegramEnabled && await this.settings.telegramOpen(ownerId);
    let created = 0;
    const now = new Date();
    await this.endLeftSignals(ownerId, pulse.symbols, now);
    await this.endHiddenSignals(ownerId, now);

    for (const result of pulse.symbols) {
      if (result.decision === 'WAIT') continue;
      if (shouldSkipSymbolAlerts(result.symbol)) continue;
      const key = this.dedupeKey(result);
      const fields = this.buildAlertFields(ownerId, result, pulse.marketPulse, key);

      const existing = await this.alertModel
        .findOne({ ownerId, dedupeKey: key })
        .select('_id telegramSentAt signalEndedAt')
        .lean();
      if (existing && !(await this.archiveIfReturned(existing, key, result.timeframe, now))) {
        await this.alertModel.updateOne(
          { _id: existing._id },
          { $set: this.buildMutableFields(ownerId, result, pulse.marketPulse, key) },
        );
        if (toTelegram && !existing.telegramSentAt) {
          await this.sendToTelegram(ownerId, existing._id, result, pulse.marketPulse, bias, settings.telegramChatId);
        }
        continue;
      }

      try {
        const doc = await this.alertModel.create({
          ...fields, ...this.levelSnapshot(result), ...(settings.slTrail ? { slTrail: true } : {}),
        });
        created++;
        if (settings.pushEnabled !== false) {
          this.notifyNewAlert(ownerId, String(doc._id), result, bias);
        }

        if (toTelegram) {
          await this.sendToTelegram(ownerId, doc._id, result, pulse.marketPulse, bias, settings.telegramChatId);
        }

        await this.runFusionMt5(ownerId, String(doc._id), result, settings);
      } catch (e: unknown) {
        const err = e as { code?: number };
        if (err?.code === 11000) {
          await this.alertModel.updateOne(
            { ownerId, dedupeKey: key },
            { $set: { ...fields, ...this.levelSnapshot(result) } },
          );
          continue;
        }
        throw e;
      }
    }

    // Nothing scanned (all symbols off, or the market of the enabled ones is closed): no guide to send.
    if (pulse.symbols.length) await this.maybeSendMarketBiasTelegram(ownerId, bias, created);

    this.lastPipelineRun = new Date();
    this.lastPipelineCreated += created;
    this.logger.log(
      `Fusion alerts owner=${ownerId}: created=${created}, bias=${bias.bias}, pulse=${pulse.marketPulse}`,
    );
    return { created, marketPulse: pulse.marketPulse, marketBias: bias };
  }

  async runPipeline(
    ownerId: string,
  ): Promise<{ created: number; marketPulse: string; marketBias: MarketBiasSummary }> {
    return this.runPipelineForOwner(ownerId);
  }

  async runPipelineForAllOwners(): Promise<{ owners: number; created: number }> {
    let owners = await this.settings.listScanOwners();
    if (!owners.length) {
      this.logger.debug('Fusion scan: no owners with settings yet');
      return { owners: 0, created: 0 };
    }
  this.lastPipelineCreated = 0;
    let created = 0;
    for (const ownerId of owners) {
      const r = await this.runPipelineForOwner(ownerId);
      created += r.created;
    }
    return { owners: owners.length, created };
  }

  getAutoScanStatus() {
    const ms = this.config.get<string>('FUSION_AGENT_ALERT_EVAL_MS') || '180000';
    return {
      enabled: this.config.get('FUSION_AGENT_AUTO_SCAN') !== 'false',
      intervalMs: Number(ms) || 180_000,
      runOnStart: this.config.get('FUSION_AGENT_RUN_ON_START') !== 'false',
      lastRunAt: this.lastPipelineRun?.toISOString() ?? null,
      lastCreated: this.lastPipelineCreated,
      note_mr:
        'Manual Scan आवश्यक नाही — API चालू असताना दर ~3 मिनिटांनी 5m/15m/1h/4h वर आपोआप fusion scan. नवीन BUY/SELL वर push + Telegram (चालू signal वर पुन्हा Telegram नाही; signal किमान एक candle बंद राहून परत आला तर नवीन alert).',
    };
  }
}