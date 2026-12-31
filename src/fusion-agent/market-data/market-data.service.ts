import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MrpcClient } from './providers/mrpc/mrpc.client';
import { CandleRecord } from './schemas/candle.schema';
import { HistoryQueryDto } from './dto/history-query.dto';
import {
  candlesAlignWithCall,
  JOURNAL_STUDY_TIMEFRAMES,
  tfMs,
} from './journal-candles.util';
import { fromBrokerTime, toBrokerTime } from './broker-clock.util';

/** Stored candles are on the broker clock; everything that is compared with a call gets real UTC times. */
const withUtcTime = <T extends { time: Date }>(rows: T[]): T[] => rows.map((row) => ({ ...row, time: fromBrokerTime(row.time) }));

@Injectable()
export class MarketDataService {
  constructor(
    private readonly mrpc: MrpcClient,
    @InjectModel(CandleRecord.name) private readonly candleModel: Model<CandleRecord>,
  ) {}

  async syncHistory(query: HistoryQueryDto) {
    const candles = await this.mrpc.getHistoricalCandles(query);
    if (!candles.length) return { insertedOrUpdated: 0, symbol: query.symbol };
    const operations = candles.map(c => ({
      updateOne: {
        filter: { provider: c.provider, symbol: c.symbol, timeframe: c.timeframe, time: c.time },
        update: { $set: c },
        upsert: true,
      },
    }));
    const result = await this.candleModel.bulkWrite(operations, { ordered: false });
    return { matched: result.matchedCount, upserted: result.upsertedCount, received: candles.length };
  }

  async getHistory(query: HistoryQueryDto) {
    const filter: any = { symbol: query.symbol, timeframe: query.timeframe, provider: 'mrpc' };
    if (query.from || query.to) {
      filter.time = {};
      if (query.from) filter.time.$gte = new Date(query.from);
      if (query.to) filter.time.$lte = new Date(query.to);
    }
    return this.candleModel.find(filter).sort({ time: -1 }).limit(query.limit).lean();
  }

  async latest(query: HistoryQueryDto) {
    return this.candleModel.findOne({
      symbol: query.symbol, timeframe: query.timeframe, provider: 'mrpc',
    }).sort({ time: -1 }).lean();
  }

  async getClosesForAnalysis(symbol: string, timeframe: string, limit = 60) {
    const rows = await this.candleModel
      .find({ symbol, timeframe, provider: 'mrpc' })
      .sort({ time: -1 })
      .limit(limit)
      .lean();
    return rows.reverse();
  }

  /** Candles at or before the call time (for journal study). Times come back in UTC. */
  async getCandlesAroundCall(symbol: string, timeframe: string, callAt: Date, limit = 80) {
    const rows = await this.candleModel
      .find({
        symbol: symbol.toUpperCase(),
        timeframe,
        provider: 'mrpc',
        time: { $lte: toBrokerTime(callAt) },
      })
      .sort({ time: -1 })
      .limit(limit)
      .lean();
    return withUtcTime(rows.reverse());
  }

  /** Bars of a period, oldest first, times in UTC. */
  async barsBetween(symbol: string, timeframe: string, from: Date, to: Date) {
    const rows = await this.candleModel
      .find({
        symbol: symbol.toUpperCase(),
        timeframe,
        provider: 'mrpc',
        time: { $gte: toBrokerTime(from), $lte: toBrokerTime(to) },
      })
      .select('time high low')
      .sort({ time: 1 })
      .lean();
    return withUtcTime(rows);
  }

  private lookbackMs(timeframe: string, bars: number): number {
    return tfMs(timeframe, bars);
  }

  /** Bars in a window around call time (not only before). */
  async getCandlesNearCall(symbol: string, timeframe: string, callAt: Date, limit = 80) {
    const padBefore = this.lookbackMs(timeframe, 60);
    const padAfter = this.lookbackMs(timeframe, 8);
    const rows = await this.candleModel
      .find({
        symbol: symbol.toUpperCase(),
        timeframe,
        provider: 'mrpc',
        time: { $gte: toBrokerTime(new Date(callAt.getTime() - padBefore)), $lte: toBrokerTime(new Date(callAt.getTime() + padAfter)) },
      })
      .sort({ time: 1 })
      .limit(limit)
      .lean();
    return withUtcTime(rows);
  }

  private async syncRangeForCall(symbol: string, timeframe: string, callAt: Date) {
    const lookbackDays = 60;
    const from = new Date(callAt.getTime() - lookbackDays * 86400000).toISOString();
    // The broker reads the end on its own clock.
    const to = toBrokerTime(new Date(callAt.getTime() + tfMs(timeframe, 4))).toISOString();
    try {
      await this.syncHistory({
        symbol: symbol.toUpperCase(),
        timeframe,
        limit: 2000,
        from,
        to,
      });
    } catch {
      /* MRPC range may fail — caller checks DB */
    }
    const recent = Date.now() - callAt.getTime() < 8 * 86400000;
    if (recent) {
      try {
        await this.syncHistory({
          symbol: symbol.toUpperCase(),
          timeframe,
          limit: 400,
        });
      } catch {
        /* ignore */
      }
    }
  }

  /** Bars after call time (for TP/SL outcome on journal). */
  async getCandlesAfterCall(symbol: string, timeframe: string, callAt: Date, maxBars = 48) {
    const symbolU = symbol.toUpperCase();
    const padAfter = this.lookbackMs(timeframe, maxBars + 4);
    const rows = await this.candleModel
      .find({
        symbol: symbolU,
        timeframe,
        provider: 'mrpc',
        time: { $gt: toBrokerTime(callAt), $lte: toBrokerTime(new Date(callAt.getTime() + padAfter)) },
      })
      .sort({ time: 1 })
      .limit(maxBars)
      .lean();
    if (rows.length >= 5) return withUtcTime(rows);
    try {
      await this.syncRangeForCall(symbolU, timeframe, callAt);
    } catch {
      /* ignore */
    }
    return withUtcTime(await this.candleModel
      .find({
        symbol: symbolU,
        timeframe,
        provider: 'mrpc',
        time: { $gt: toBrokerTime(callAt), $lte: toBrokerTime(new Date(callAt.getTime() + padAfter)) },
      })
      .sort({ time: 1 })
      .limit(maxBars)
      .lean());
  }

  /** Last N bars ending at/near call time (not “latest market” unless call is recent). */
  async getCandlesWindowForCall(
    symbol: string,
    timeframe: string,
    callAt: Date,
    count = 30,
  ): Promise<Awaited<ReturnType<MarketDataService['getCandlesAroundCall']>>> {
    const symbolU = symbol.toUpperCase();
    let rows = await this.getCandlesAroundCall(symbolU, timeframe, callAt, count + 20);
    if (rows.length < 5 || !candlesAlignWithCall(rows, callAt, timeframe)) {
      rows = await this.getCandlesNearCall(symbolU, timeframe, callAt, count + 30);
    }
    if (rows.length < 5 || !candlesAlignWithCall(rows, callAt, timeframe)) {
      await this.syncRangeForCall(symbolU, timeframe, callAt);
      rows = await this.getCandlesAroundCall(symbolU, timeframe, callAt, count + 30);
      if (rows.length < 5 || !candlesAlignWithCall(rows, callAt, timeframe, 8)) {
        rows = await this.getCandlesNearCall(symbolU, timeframe, callAt, count + 40);
      }
    }
    const at = callAt.getTime();
    const slack = tfMs(timeframe, 2);
    const clipped = rows.filter(r => new Date(r.time).getTime() <= at + slack);
    return clipped.slice(-count);
  }

  /**
   * Journal Study: per-call MRPC window on 4h, 1h, 15m, 5m (+ entry TF if different).
   */
  async prepareJournalStudyCandles(
    symbol: string,
    callAt: Date,
    preferredTf?: string,
  ): Promise<{
    primaryTimeframe: string;
    primary: Awaited<ReturnType<MarketDataService['getCandlesAroundCall']>>;
    multi: Record<string, Awaited<ReturnType<MarketDataService['getCandlesAroundCall']>>>;
  }> {
    const symbolU = symbol.toUpperCase();
    const order = [
      ...(preferredTf ? [preferredTf] : []),
      ...JOURNAL_STUDY_TIMEFRAMES,
    ].filter((v, i, a) => a.indexOf(v) === i);

    const multi: Record<string, Awaited<ReturnType<MarketDataService['getCandlesAroundCall']>>> = {};
    for (const tf of order) {
      const window = await this.getCandlesWindowForCall(symbolU, tf, callAt, 25);
      if (window.length >= 5 && candlesAlignWithCall(window, callAt, tf, 6)) {
        multi[tf] = window;
      }
    }

    const primaryTimeframe =
      (preferredTf && multi[preferredTf]?.length ? preferredTf : null) ||
      (multi['5m']?.length ? '5m' : null) ||
      (multi['15m']?.length ? '15m' : null) ||
      Object.keys(multi)[0] ||
      preferredTf ||
      '5m';

    const primary = multi[primaryTimeframe] ?? [];
    return { primaryTimeframe, primary, multi };
  }

  /** @deprecated use prepareJournalStudyCandles */
  async ensureCandlesAroundCall(symbol: string, timeframe: string, callAt: Date, _minBars = 15) {
    const r = await this.prepareJournalStudyCandles(symbol, callAt, timeframe);
    return { candles: r.primary, timeframeUsed: r.primaryTimeframe };
  }

  async verifyAllPairs(symbols: string[], timeframes: string[]) {
    const results: { symbol: string; timeframe: string; ok: boolean; received: number; error?: string }[] = [];
    for (const symbol of symbols) {
      for (const timeframe of timeframes) {
        try {
          const r = await this.syncHistory({ symbol, timeframe, limit: 50 });
          const received = 'received' in r ? (r as { received: number }).received : 0;
          results.push({
            symbol,
            timeframe,
            ok: received > 0,
            received,
          });
        } catch (e) {
          results.push({
            symbol,
            timeframe,
            ok: false,
            received: 0,
            error: (e as Error).message,
          });
        }
      }
    }
    return {
      total: results.length,
      passed: results.filter(x => x.ok).length,
      results,
    };
  }
}
