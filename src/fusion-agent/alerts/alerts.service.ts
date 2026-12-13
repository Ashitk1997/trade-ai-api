import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage } from 'mongoose';
import { FusionService, SymbolFusionResult } from '../sentiment/fusion.service';
import type { MarketBiasSummary } from '../sentiment/market-bias.util';
import { fusionStrategyDisplayName } from '../common/strategy-display.util';
import { FusionAlertMt5Service } from './fusion-alert-mt5.service';
import type { AlertSettingsDocument } from '../settings/schemas/alert-settings.schema';
import { AlertEvent } from './schemas/alert-event.schema';
import { TelegramService } from './telegram.service';
import { SettingsService } from '../settings/settings.service';
import { shouldSkipSymbolAlerts } from '../common/market-hours';
import { AlertOutcomeService } from './alert-outcome.service';
import { PushNotificationService } from '../../notifications/push-notification.service';
import { FusionDirectionService } from '../direction/fusion-direction.service';

@Injectable()
export class AlertsService implements OnModuleInit {
  private readonly logger = new Logger(AlertsService.name);
  private lastPipelineRun: Date | null = null;
  private lastPipelineCreated = 0;
  private readonly lastMarketBiasByOwner = new Map<string, MarketBiasSummary>();
  private readonly lastBiasTelegramAtByOwner = new Map<string, number>();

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

  /** One stored row per symbol + timeframe + side (no time bucket). */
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

  /** Keep newest per symbol+timeframe+decision; align dedupeKey; drop extras. */
  async cleanupDuplicates(): Promise<number> {
    const groups = await this.alertModel.aggregate<{
      _id: { symbol: string; timeframe: string; decision: string };
      docs: { id: unknown; createdAt: Date }[];
    }>([
      {
        $group: {
          _id: { symbol: '$symbol', timeframe: '$timeframe', decision: '$decision' },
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

    const survivors = await this.alertModel.find({}).select('symbol timeframe decision dedupeKey').lean();
    for (const doc of survivors) {
      const expected = `${doc.symbol}:${doc.timeframe}:${doc.decision}`;
      if (doc.dedupeKey !== expected) {
        await this.alertModel.updateOne({ _id: doc._id }, { $set: { dedupeKey: expected } });
      }
    }

    let removedByKey = 0;
    const dupKeys = await this.alertModel.aggregate<{ _id: string; docs: { id: unknown; createdAt: Date }[] }>([
      { $group: { _id: '$dedupeKey', docs: { $push: { id: '$_id', createdAt: '$createdAt' } }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ]);
    const keyDeletes: unknown[] = [];
    for (const g of dupKeys) {
      const sorted = [...g.docs].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
      for (let i = 1; i < sorted.length; i++) keyDeletes.push(sorted[i].id);
    }
    if (keyDeletes.length) {
      const r = await this.alertModel.deleteMany({ _id: { $in: keyDeletes } });
      removedByKey = r.deletedCount ?? 0;
    }

    return idsToDelete.length + removedByKey;
  }

  async deleteAll(ownerId: string): Promise<number> {
    const r = await this.alertModel.deleteMany({ ownerId });
    const n = r.deletedCount ?? 0;
    this.logger.log(`Deleted all alerts: count=${n}`);
    return n;
  }

  async list(ownerId: string, limit = 50, symbol?: string) {
    try {
      await this.outcomes.refreshTradeOutcomes(Math.min(limit, 50));
    } catch (e) {
      this.logger.warn(`Alert outcome refresh skipped: ${(e as Error).message}`);
    }

    const match: Record<string, string> = { ownerId };
    if (symbol) match.symbol = symbol.toUpperCase();

    const pipeline: PipelineStage[] = [];
    if (Object.keys(match).length) pipeline.push({ $match: match });
    pipeline.push(
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: { symbol: '$symbol', timeframe: '$timeframe', decision: '$decision' },
          doc: { $first: '$$ROOT' },
        },
      },
      { $replaceRoot: { newRoot: '$doc' } },
      { $sort: { createdAt: -1 } },
      { $limit: limit },
    );

    return this.alertModel.aggregate(pipeline);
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

  getLastMarketBias(ownerId: string): MarketBiasSummary | null {
    return this.lastMarketBiasByOwner.get(ownerId) ?? null;
  }

  private async maybeSendMarketBiasTelegram(ownerId: string, bias: MarketBiasSummary, created: number): Promise<void> {
    const settings = await this.settings.getOrCreate(ownerId);
    if (!settings.telegramEnabled) return;
    const chatId = settings.telegramChatId;
    if (created > 0) return;
    const now = Date.now();
    const last = this.lastBiasTelegramAtByOwner.get(ownerId) ?? 0;
    if (now - last < 15 * 60_000) return;
    this.lastBiasTelegramAtByOwner.set(ownerId, now);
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
    let created = 0;

    for (const result of pulse.symbols) {
      if (result.decision === 'WAIT') continue;
      if (shouldSkipSymbolAlerts(result.symbol)) continue;
      const key = this.dedupeKey(result);
      const fields = this.buildAlertFields(ownerId, result, pulse.marketPulse, key);

      const existing = await this.alertModel
        .findOne({ ownerId, dedupeKey: key })
        .select('_id telegramSentAt telegramMessageId')
        .lean();
      if (existing) {
        await this.alertModel.updateOne(
          { _id: existing._id },
          { $set: this.buildMutableFields(ownerId, result, pulse.marketPulse, key) },
        );
        if (settings.telegramEnabled && !existing.telegramSentAt) {
          const messageId = await this.telegram.sendAlert(result, pulse.marketPulse, bias, settings.telegramChatId);
          if (messageId != null) {
            await this.alertModel.updateOne(
              { _id: existing._id },
              { $set: { telegramSentAt: new Date(), telegramMessageId: messageId } },
            );
          }
        }
        continue;
      }

      try {
        const doc = await this.alertModel.create({ ...fields, ...this.levelSnapshot(result) });
        created++;
        if (settings.pushEnabled !== false) {
          this.notifyNewAlert(ownerId, String(doc._id), result, bias);
        }

        if (settings.telegramEnabled) {
          const messageId = await this.telegram.sendAlert(result, pulse.marketPulse, bias, settings.telegramChatId);
          if (messageId != null) {
            doc.telegramSentAt = new Date();
            doc.telegramMessageId = messageId;
            await doc.save();
          }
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

    await this.maybeSendMarketBiasTelegram(ownerId, bias, created);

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
        'Manual Scan आवश्यक नाही — API चालू असताना दर ~3 मिनिटांनी 5m/15m/1h/4h वर आपोआप fusion scan. नवीन BUY/SELL वर push + Telegram (जुने dedupe key वर पुन्हा Telegram नाही).',
    };
  }
}