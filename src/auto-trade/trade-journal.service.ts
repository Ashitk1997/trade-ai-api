import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { pipRuleCaption } from '../candlestick-strategies/core/pip-calculation.util';
import { getStrategyDefinition } from '../strategies/strategy-catalog';
import { istDay, strategyResults } from './strategy-results';
import { pricePointsToPips, pricePointsToUsd, signedPoints } from './profit-protect.util';
import { TradeExitReason, TradeJournal, TradeJournalDocument } from './trade-journal.schema';

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** IST calendar `YYYY-MM-DD` → UTC Date at 00:00 IST (inclusive range start). */
export function istDayStartUtc(dateKey: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!m) return undefined;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!Number.isFinite(y) || mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
  const utcMs = Date.UTC(y, mo - 1, d, 0, 0, 0, 0) - IST_OFFSET_MS;
  return new Date(utcMs);
}

/** Inclusive IST end date → exclusive UTC instant (start of next IST day). */
export function istDayEndExclusiveUtc(dateKey: string): Date | undefined {
  const start = istDayStartUtc(dateKey);
  if (!start) return undefined;
  return new Date(start.getTime() + 24 * 60 * 60 * 1000);
}

export function istPeriodStart(period: 'day' | 'week', now = new Date()): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const start = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
  if (period === 'week') {
    const weekday = start.getUTCDay();
    const back = weekday === 0 ? 6 : weekday - 1;
    start.setUTCDate(start.getUTCDate() - back);
  }
  return new Date(start.getTime() - IST_OFFSET_MS);
}

@Injectable()
export class TradeJournalService {
  constructor(@InjectModel(TradeJournal.name) private readonly journals: Model<TradeJournal>) {}

  async recordOpen(input: {
    ownerId: string;
    accountId: string;
    ticket: number;
    symbol: string;
    side: 'BUY' | 'SELL';
    volume: number;
    entryPrice: number;
    stopLoss?: number;
    takeProfit1?: number;
    takeProfit2?: number;
    strategyId?: string;
  }) {
    await this.journals.findOneAndUpdate(
      { ownerId: new Types.ObjectId(input.ownerId), ticket: input.ticket },
      {
        $setOnInsert: {
          ownerId: new Types.ObjectId(input.ownerId),
          accountId: new Types.ObjectId(input.accountId),
          ticket: input.ticket,
          openedAt: new Date(),
          exitReason: 'OPEN',
        },
        $set: {
          symbol: input.symbol,
          side: input.side,
          volume: input.volume,
          entryPrice: input.entryPrice,
          stopLoss: input.stopLoss,
          takeProfit1: input.takeProfit1,
          takeProfit2: input.takeProfit2,
          strategyId: input.strategyId,
        },
      },
      { upsert: true },
    ).exec();
  }

  async recordClose(input: {
    ownerId: string;
    ticket: number;
    exitPrice: number;
    exitReason: Exclude<TradeExitReason, 'OPEN'>;
    tp1Hit: boolean;
    tp2Hit: boolean;
    side: 'BUY' | 'SELL';
    entryPrice: number;
    volume: number;
    symbol: string;
    accountId: string;
    stopLoss?: number;
    takeProfit1?: number;
    takeProfit2?: number;
    strategyId?: string;
    /** Best price seen while open (the managed plan's HIGH). */
    highPrice?: number;
    /** A part closed earlier: `points` and `usd` are then those of the whole trade. */
    booked?: { price: number; share: number };
  }) {
    const existing = await this.journals.findOne({
      ownerId: new Types.ObjectId(input.ownerId),
      ticket: input.ticket,
    }).exec();
    if (existing?.closedAt) return;

    const last = signedPoints(input.side, input.entryPrice, input.exitPrice);
    const points = input.booked
      ? round2(signedPoints(input.side, input.entryPrice, input.booked.price) * input.booked.share + last * (1 - input.booked.share))
      : last;
    const pips = pricePointsToPips(points, input.symbol);
    const usd = pricePointsToUsd(points, input.volume);
    const high = input.highPrice === undefined || !(input.highPrice > 0) ? undefined
      : input.side === 'BUY' ? Math.max(input.highPrice, input.exitPrice) : Math.min(input.highPrice, input.exitPrice);
    const highPoints = high === undefined ? undefined : Math.max(0, signedPoints(input.side, input.entryPrice, high));
    const highFields = high === undefined || input.entryPrice <= 0 ? {} : {
      highPrice: high, highPoints, highPips: pricePointsToPips(highPoints!, input.symbol), highUsd: pricePointsToUsd(highPoints!, input.volume),
    };
    await this.journals.findOneAndUpdate(
      { ownerId: new Types.ObjectId(input.ownerId), ticket: input.ticket },
      {
        $setOnInsert: {
          ownerId: new Types.ObjectId(input.ownerId),
          accountId: new Types.ObjectId(input.accountId),
          ticket: input.ticket,
          openedAt: new Date(),
          symbol: input.symbol,
          side: input.side,
          volume: input.volume,
          entryPrice: input.entryPrice,
          stopLoss: input.stopLoss,
          takeProfit1: input.takeProfit1,
          takeProfit2: input.takeProfit2,
          strategyId: input.strategyId,
        },
        $set: {
          exitPrice: input.exitPrice,
          exitReason: input.exitReason,
          tp1Hit: input.tp1Hit,
          tp2Hit: input.tp2Hit,
          slHit: input.exitReason === 'SL',
          points,
          pips,
          usd,
          ...highFields,
          closedAt: new Date(),
        },
      },
      { upsert: true },
    ).exec();
  }

  async sumClosedPoints(input: {
    ownerId: string;
    accountId?: string;
    strategyId?: string;
    closedSince?: Date;
    closedBefore?: Date;
  }): Promise<number> {
    const filter: Record<string, unknown> = {
      ownerId: new Types.ObjectId(input.ownerId),
      closedAt: { $exists: true },
    };
    if (input.accountId) filter.accountId = new Types.ObjectId(input.accountId);
    if (input.strategyId) filter.strategyId = input.strategyId;
    const closedAt: Record<string, Date> = {};
    if (input.closedSince) closedAt.$gte = input.closedSince;
    if (input.closedBefore) closedAt.$lt = input.closedBefore;
    if (Object.keys(closedAt).length > 0) filter.closedAt = closedAt;
    const rows = await this.journals.find(filter).select({ points: 1 }).lean().exec();
    return round2(rows.reduce((sum, row) => sum + (typeof row.points === 'number' ? row.points : 0), 0));
  }

  async sumClosedUsd(input: {
    ownerId: string;
    accountId?: string;
    strategyId?: string;
    closedSince?: Date;
    closedBefore?: Date;
  }): Promise<number> {
    const filter: Record<string, unknown> = {
      ownerId: new Types.ObjectId(input.ownerId),
      closedAt: { $exists: true },
    };
    if (input.accountId) filter.accountId = new Types.ObjectId(input.accountId);
    if (input.strategyId) filter.strategyId = input.strategyId;
    const closedAt: Record<string, Date> = {};
    if (input.closedSince) closedAt.$gte = input.closedSince;
    if (input.closedBefore) closedAt.$lt = input.closedBefore;
    if (Object.keys(closedAt).length > 0) filter.closedAt = closedAt;
    const rows = await this.journals.find(filter).select({ usd: 1 }).lean().exec();
    return round2(rows.reduce((sum, row) => sum + (typeof row.usd === 'number' ? row.usd : 0), 0));
  }

  async listClosedTrades(input: {
    ownerId: string;
    accountId?: string;
    closedSince?: Date;
    closedBefore?: Date;
    limit?: number;
  }) {
    const filter: Record<string, unknown> = {
      ownerId: new Types.ObjectId(input.ownerId),
      closedAt: { $exists: true, $ne: null },
    };
    if (input.accountId) filter.accountId = new Types.ObjectId(input.accountId);
    const closedAt: Record<string, Date> = {};
    if (input.closedSince) closedAt.$gte = input.closedSince;
    if (input.closedBefore) closedAt.$lt = input.closedBefore;
    if (Object.keys(closedAt).length > 0) filter.closedAt = closedAt;

    const limit = Math.min(500, Math.max(1, Math.floor(input.limit ?? 300)));
    const rows = await this.journals
      .find(filter)
      .sort({ closedAt: -1 })
      .limit(limit)
      .lean()
      .exec();

    return rows.map((row) => ({
      accountId: String(row.accountId),
      ticket: row.ticket,
      symbol: row.symbol,
      side: row.side,
      volume: row.volume,
      entryPrice: row.entryPrice,
      exitPrice: row.exitPrice,
      profit: row.usd,
      strategyId: row.strategyId,
      exitReason: row.exitReason,
      points: row.points,
      pips: row.pips,
      openedAt: row.openedAt,
      closedAt: row.closedAt,
      source: 'journal' as const,
    }));
  }

  /** The user's own closed trades of the last `days` IST days, by strategy (Dashboard). */
  async results(ownerId: string, days: number) {
    const today = istDay(Date.now());
    const from = istDay(istDayStartUtc(today)!.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
    return this.resultsBetween(ownerId, from, today);
  }

  /** The user's own closed trades from one IST day to another, both included. At most 366 days, the newest ones. */
  async resultsBetween(ownerId: string, first: string, to: string) {
    const DAY = 24 * 60 * 60 * 1000;
    const end = istDayStartUtc(to)!.getTime() + DAY;
    const start = Math.max(istDayStartUtc(first)!.getTime(), end - 366 * DAY);
    const from = istDay(start);
    const rows = await this.journals
      .find({ ownerId: new Types.ObjectId(ownerId), closedAt: { $gte: new Date(start), $lt: new Date(end) } })
      .select('strategyId pips highPips exitReason closedAt')
      .lean()
      .exec();
    return { from, to, ...strategyResults(rows, (id) => getStrategyDefinition(id)?.name) };
  }

  async report(ownerId: string, period: 'day' | 'week', usdInr: number | undefined) {
    const inrOf = (usd: number) => inrAt(usd, usdInr);
    const from = istPeriodStart(period);
    const rows = await this.journals
      .find({
        ownerId: new Types.ObjectId(ownerId),
        closedAt: { $gte: from },
      })
      .sort({ closedAt: -1 })
      .limit(200)
      .exec();

    const trades = rows.map((row) => this.toRow(row, usdInr));
    const totalPips = trades.reduce((sum, row) => sum + row.pips, 0);
    const totalUsd = trades.reduce((sum, row) => sum + row.usd, 0);
    const withHigh = trades.filter((row) => row.highUsd !== undefined);
    const highUsd = withHigh.reduce((sum, row) => sum + row.highUsd!, 0);
    const byStrategyMap = new Map<string, {
    strategyId: string;
    trades: number;
    wins: number;
    losses: number;
    pips: number;
    usd: number;
    }>();
    for (const row of trades) {
      const strategyId = row.strategyId?.trim() || 'UNKNOWN';
      const bucket = byStrategyMap.get(strategyId) ?? {
        strategyId,
        trades: 0,
        wins: 0,
        losses: 0,
        pips: 0,
        usd: 0,
      };
      bucket.trades += 1;
      if (row.usd > 0) bucket.wins += 1;
      else bucket.losses += 1;
      bucket.pips += row.pips;
      bucket.usd += row.usd;
      byStrategyMap.set(strategyId, bucket);
    }
    const byStrategy = [...byStrategyMap.values()]
      .map((row) => ({
        ...row,
        pips: round2(row.pips),
        usd: round2(row.usd),
        inr: inrOf(row.usd),
      }))
      .sort((a, b) => b.trades - a.trades || b.usd - a.usd);
    return {
      period,
      from,
      usdInr,
      pipRule: pipRuleCaption(),
      trades,
      byStrategy,
      totals: {
        trades: trades.length,
        wins: trades.filter((row) => row.usd > 0).length,
        losses: trades.filter((row) => row.usd <= 0).length,
        pips: round2(totalPips),
        usd: round2(totalUsd),
        inr: inrOf(totalUsd),
        /** Over the trades that have a HIGH; missed = HIGH − what they made. */
        high: withHigh.length ? {
          trades: withHigh.length,
          pips: round2(withHigh.reduce((sum, row) => sum + row.highPips!, 0)),
          usd: round2(highUsd),
          inr: inrOf(highUsd),
          missedUsd: round2(highUsd - withHigh.reduce((sum, row) => sum + row.usd, 0)),
        } : undefined,
      },
    };
  }

  private toRow(row: TradeJournalDocument, usdInr: number | undefined) {
    const usd = row.usd ?? 0;
    return {
      ticket: row.ticket,
      symbol: row.symbol,
      side: row.side,
      volume: row.volume,
      strategyId: row.strategyId,
      entry: row.entryPrice,
      stopLoss: row.stopLoss,
      takeProfit1: row.takeProfit1,
      takeProfit2: row.takeProfit2,
      exit: row.exitPrice,
      exitReason: row.exitReason,
      tp1Hit: row.tp1Hit,
      tp2Hit: row.tp2Hit,
      slHit: row.slHit,
      points: round2(row.points ?? 0),
      pips: round2(row.pips ?? 0),
      usd: round2(usd),
      inr: inrAt(usd, usdInr),
      highPrice: row.highPrice,
      highPoints: row.highPoints === undefined ? undefined : round2(row.highPoints),
      highPips: row.highPips === undefined ? undefined : round2(row.highPips),
      highUsd: row.highUsd === undefined ? undefined : round2(row.highUsd),
      highInr: row.highUsd === undefined ? undefined : inrAt(row.highUsd, usdInr),
      openedAt: row.openedAt,
      closedAt: row.closedAt,
    };
  }
}

/** Undefined when no rate is known. */
function inrAt(usd: number, usdInr: number | undefined): number | undefined {
  return usdInr === undefined ? undefined : round2(usd * usdInr);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
