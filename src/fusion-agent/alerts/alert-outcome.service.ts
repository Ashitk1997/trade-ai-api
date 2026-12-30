import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { AlertEvent } from './schemas/alert-event.schema';
import { TelegramService } from './telegram.service';
import { MarketDataService } from '../market-data/market-data.service';
import { SettingsService } from '../settings/settings.service';
import { alertOutcomeSummaries, detectHits, finalizeAlertSlByLastClose, untilBackAtEntry } from './alert-outcome.util';
import { buildLevelOutcome } from '../journal/journal-outcome.util';
import { LearnedStrategyAlertsService } from '../strategies/learned-strategy-alerts.service';
import { filterClosedCandles } from '../market-data/journal-candles.util';

@Injectable()
export class AlertOutcomeService {
  private readonly logger = new Logger(AlertOutcomeService.name);

  constructor(
    @InjectModel(AlertEvent.name) private readonly alertModel: Model<AlertEvent>,
    private readonly telegram: TelegramService,
    private readonly market: MarketDataService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
    private readonly learnedAlerts: LearnedStrategyAlertsService,
  ) {}

  private monitorTf(): string {
    return this.config.get<string>('ALERT_OUTCOME_TIMEFRAME') || '5m';
  }

  private refreshing?: Promise<number>;

  /** MRPC candles after alert → TP/SL hits + points for UI (not only latest bar). One run at a time; a second call joins it. */
  refreshTradeOutcomes(limit = 50): Promise<number> {
    this.refreshing ??= this.runRefresh(limit).finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async runRefresh(limit: number): Promise<number> {
    const rows = await this.alertModel
      .find({
        decision: { $in: ['BUY', 'SELL'] },
        entry: { $ne: null },
        sl: { $ne: null },
      })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    let updated = 0;
    for (const alert of rows) {
      const signalAt = alert.signalAt ?? alert.telegramSentAt ?? alert.createdAt;
      const created =
        signalAt instanceof Date ? signalAt : signalAt ? new Date(signalAt) : null;
      if (!created) continue;

      const entry = alert.signalEntry ?? alert.entry;
      const sl = alert.signalSl ?? alert.sl;
      if (entry == null || sl == null) continue;

      const tf = alert.timeframe || this.monitorTf();
      const [afterRaw, beforeRaw] = await Promise.all([
        this.market.getCandlesAfterCall(alert.symbol, tf, created, 200),
        this.market.getCandlesAroundCall(alert.symbol, tf, created, 15),
      ]);
      const afterClosed = filterClosedCandles(afterRaw, tf);
      if (!afterClosed.length) continue;

      const mapC = (list: typeof afterRaw) =>
        list.map(c => ({ time: c.time, o: c.open, h: c.high, l: c.low, c: c.close }));
      const tp1 = alert.signalTp1 ?? alert.tp1;
      const candles = mapC(afterClosed);
      const afterMapped = alert.slTrail && tp1 != null ? untilBackAtEntry(alert.decision, entry, tp1, candles) : candles;
      let level = buildLevelOutcome({
        symbol: alert.symbol,
        side: alert.decision,
        entry,
        sl,
        tp1: alert.signalTp1 ?? alert.tp1,
        tp2: alert.signalTp2 ?? alert.tp2,
        tp3: alert.signalTp3 ?? alert.tp3,
        callAt: created,
        beforeCall: mapC(beforeRaw),
        afterCall: afterMapped,
      });
      level = {
        ...level,
        outcome: finalizeAlertSlByLastClose(alert.decision, sl, afterMapped, level.outcome),
      };

      const snapPatch =
        alert.signalAt == null
          ? {
              signalAt: created,
              signalEntry: entry,
              signalSl: sl,
              signalTp1: alert.tp1,
              signalTp2: alert.tp2,
              signalTp3: alert.tp3,
            }
          : {};
      const o = level.outcome;
      const p = o.profit;
      const { summaryMr, summaryEn } = alertOutcomeSummaries(o);

      const strategyPatch = await this.resolveSignalStrategy(
        String(alert.ownerId),
        alert.symbol,
        tf,
        alert.decision,
        alert,
      );

      const patchSet: Record<string, unknown> = {
        ...strategyPatch,
        ...snapPatch,
        tradeOutcome: {
          tp1Hit: o.tp1Hit,
          tp2Hit: o.tp2Hit,
          tp3Hit: o.tp3Hit,
          slHit: o.slHit,
          slWickOnly: level.metrics.slWickOnly === true,
          firstEvent: o.firstEvent,
          bestHitPts: p?.bestHitPts,
          maxHighPts: p?.maxHighPts,
          returnFromHighPts: p?.returnFromHighPts,
          slLossPts: o.slHit ? p?.slLossPts : undefined,
          summaryMr,
          summaryEn,
          computedAt: new Date(),
        },
      };
      await this.alertModel.updateOne({ _id: alert._id }, { $set: patchSet });
      updated++;
    }
    return updated;
  }

  private async resolveSignalStrategy(
    ownerId: string,
    symbol: string,
    tf: string,
    decision: string,
    existing: {
      signalStrategy?: string;
      learnedStrategy?: string;
      learnedStrategyCount?: number;
      signalStrategySource?: string;
    },
  ) {
    if (existing.signalStrategy && existing.signalStrategySource) {
      return {};
    }
    if (!['BUY', 'SELL'].includes(decision)) return {};

    const minOcc =
      (await this.settings.getOrCreate(ownerId)).learnedStrategyMinOccurrence ??
      Number(this.config.get('LEARNED_STRATEGY_MIN_OCCURRENCE') ?? 1);

    const chart = await this.learnedAlerts.detectChartMatches(symbol, tf);
    const chartBest = this.learnedAlerts.bestForSide(chart, decision);
    const journal = (await this.learnedAlerts.matchForSymbol(ownerId, symbol, tf, minOcc)).find(
      m => m.side === decision && m.strength >= 0.42,
    );

    if (journal) {
      return {
        signalStrategy: journal.name,
        signalStrategySource: 'journal',
        learnedStrategy: journal.name,
        learnedStrategyCount: journal.occurrenceCount,
      };
    }
    if (chartBest && chartBest.strength >= 0.4) {
      return {
        signalStrategy: chartBest.name,
        signalStrategySource: 'ai',
        learnedStrategy: chartBest.name,
      };
    }
  const fusionName = decision === 'BUY' ? 'FUSION_BULLISH' : 'FUSION_BEARISH';
    return {
      signalStrategy: fusionName,
      signalStrategySource: 'fusion',
      learnedStrategy: fusionName,
    };
  }

  async checkOpenAlerts(): Promise<number> {
    await this.refreshTradeOutcomes(50);

    if (!this.config.get('TELEGRAM_BOT_TOKEN') || !this.telegram.configured) return 0;

    const open = await this.alertModel
      .find({
        telegramMessageId: { $exists: true, $ne: null },
        decision: { $in: ['BUY', 'SELL'] },
        telegramSlAt: null,
        telegramTp3At: null,
        sl: { $ne: null },
      })
      .limit(80)
      .lean();

    let replies = 0;
    const priceCache = new Map<string, { high: number; low: number; close: number } | null>();
    const chatByOwner = new Map<string, string>();

    for (const alert of open) {
      if (alert.telegramTp1At && alert.telegramTp2At && alert.telegramTp3At) continue;

      let bar = priceCache.get(alert.symbol);
      if (bar === undefined) {
        const tf = alert.timeframe || this.monitorTf();
        const row = await this.market.latest({ symbol: alert.symbol, timeframe: tf, limit: 1 });
        bar = row && Number.isFinite(row.high) && Number.isFinite(row.low) && Number.isFinite(row.close)
          ? { high: row.high, low: row.low, close: row.close }
          : null;
        priceCache.set(alert.symbol, bar);
      }
      if (!bar) continue;

      // SL trail: from TP1 on the SL is at the entry.
      const entry = alert.signalEntry ?? alert.entry;
      const slAtEntry = Boolean(alert.slTrail && alert.telegramTp1At) && entry != null;
      const sl = slAtEntry ? entry : alert.sl;
      const hits = detectHits(alert.decision, bar, {
        sl,
        tp1: alert.tp1,
        tp2: alert.tp2,
        tp3: alert.tp3,
      });

      const levels: { kind: 'TP1' | 'TP2' | 'TP3'; value?: number; sentAt?: Date; field: string }[] = [
        { kind: 'TP1', value: alert.tp1, sentAt: alert.telegramTp1At, field: 'telegramTp1At' },
        { kind: 'TP2', value: alert.tp2, sentAt: alert.telegramTp2At, field: 'telegramTp2At' },
        { kind: 'TP3', value: alert.tp3, sentAt: alert.telegramTp3At, field: 'telegramTp3At' },
      ];

      for (const lv of levels) {
        if (lv.sentAt || lv.value == null) continue;
        const hit =
          lv.kind === 'TP1' ? hits.tp1 : lv.kind === 'TP2' ? hits.tp2 : hits.tp3;
        if (!hit) continue;

        const claimed = await this.alertModel.findOneAndUpdate(
          { _id: alert._id, [lv.field]: null },
          { $set: { [lv.field]: new Date(), exitPrice: lv.value } },
          { returnDocument: 'after' },
        );
        if (!claimed) continue;
        // Another account's row of the same message: that one replies.
        if (alert.telegramRepeat || !(await this.settings.telegramOpen(alert.ownerId))) continue;

        let chatOverride = chatByOwner.get(alert.ownerId);
        if (chatOverride === undefined) {
          const doc = await this.settings.getOrCreate(alert.ownerId);
          chatOverride = doc.telegramChatId ?? '';
          chatByOwner.set(alert.ownerId, chatOverride);
        }
        const ok = await this.telegram.replyAlertOutcome({
          symbol: alert.symbol,
          decision: alert.decision,
          kind: lv.kind,
          level: lv.value,
          slMovedTo: alert.slTrail && lv.kind === 'TP1' ? entry : undefined,
          priceNow: bar.close,
          replyToMessageId: alert.telegramMessageId!,
          chatIdOverride: chatOverride || undefined,
        });
        if (ok) {
          replies++;
          alert[lv.field as 'telegramTp1At'] = claimed[lv.field as 'telegramTp1At'];
        }
      }

      const tpTouched = hits.tp1 || hits.tp2 || hits.tp3;
      if (hits.sl && !tpTouched && !alert.telegramSlAt) {
        const claimed = await this.alertModel.findOneAndUpdate(
          { _id: alert._id, telegramSlAt: null },
          { $set: { telegramSlAt: new Date(), exitPrice: sl } },
        );
        if (!claimed) continue;
        // Another account's row of the same message: that one replies.
        if (alert.telegramRepeat || !(await this.settings.telegramOpen(alert.ownerId))) continue;

        let chatOverride = chatByOwner.get(alert.ownerId);
        if (chatOverride === undefined) {
          const doc = await this.settings.getOrCreate(alert.ownerId);
          chatOverride = doc.telegramChatId ?? '';
          chatByOwner.set(alert.ownerId, chatOverride);
        }
        const ok = await this.telegram.replyAlertOutcome({
          symbol: alert.symbol,
          decision: alert.decision,
          kind: 'SL',
          level: sl,
          slAtEntry,
          priceNow: bar.close,
          replyToMessageId: alert.telegramMessageId!,
          chatIdOverride: chatOverride || undefined,
        });
        if (ok) {
          replies++;
          alert.telegramSlAt = claimed.telegramSlAt;
        }
      }
    }

    if (replies > 0) this.logger.log(`Telegram TP/SL replies: ${replies}`);
    return replies;
  }
}