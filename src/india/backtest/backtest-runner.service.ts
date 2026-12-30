import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BrokerRegistry } from '../broker/broker.registry';
import {
  BrokerAdapter, BrokerAuthError, BrokerCredentials, LOOKBACK_DAYS, OptionBar, OptionType, STRIKE_STEP, Underlying,
} from '../broker/broker.types';
import { decrypt, indiaEncryptionKey } from '../common/encryption';
import { BrokerAccount } from '../engine/schemas';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock } from '../market/session';
import { findStrategy } from '../strategy/strategy.registry';
import { Bar, optionsOf, Setup } from '../strategy/strategy.types';
import { Backtest, BacktestDocument, BacktestTrades, ended, itemsOf } from './backtest.schema';
import { optionCharges } from './charges';
import { impliedVolatility, nearestExpiry, OptionAt, optionPremium, tradesOn, volatilityFromVix } from './premium';
import { BacktestTrade, round, summarize } from './report';
import { Fill, FollowedTrade, groupMinutes, optionPrice, runDay } from './simulate';
import { UpstoxIndex } from './upstox-index';

/** Upstox sends at most one month of one-minute candles at once, Dhan 90 days. */
const CHUNK_DAYS = 28;
const HEARTBEAT_MS = 10_000;
const TRIES = 4;

/** Option prices of one index on one day, by series and minute. */
type DayPrices = Map<string, Map<number, OptionBar>>;
type Entered = FollowedTrade & { setup: Setup };
type Call = <T>(work: (credentials: BrokerCredentials, broker: BrokerAdapter) => Promise<T>) => Promise<T>;

class CancelledError extends Error {}

const shiftDay = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Every sale of a trade and its share of the position. */
function salesOf({ partial, partialShare = 1 / 2, parts, exit }: FollowedTrade): Array<{ fill: Fill; share: number }> {
  if (parts) {
    const total = parts.reduce((sum, { lots }) => sum + lots, 0);
    return parts.map(({ fill, lots }) => ({ fill, share: lots / total }));
  }
  return partial && partialShare ? [{ fill: partial, share: partialShare }, { fill: exit, share: 1 - partialShare }] : [{ fill: exit, share: 1 }];
}

/** Rupees of each sell order: parts sold in the same minute are one order. */
function orderValues(sales: Array<{ fill: Fill; share: number }>, prices: number[], quantity: number): number[] {
  const orders = new Map<number, number>();
  sales.forEach(({ fill, share }, i) => {
    const time = fill.bar.time;
    orders.set(time, (orders.get(time) ?? 0) + prices[i] * quantity * share);
  });
  return [...orders.values()];
}

/** The trade as the index saw it. */
function describe(trade: Entered, underlying: Underlying): BacktestTrade {
  const { setup, entry, partial, parts, exit, reason } = trade;
  const out = salesOf(trade).reduce((sum, { fill, share }) => sum + fill.spot * share, 0);
  const step = STRIKE_STEP[underlying];
  return {
    side: setup.side,
    entryAt: entry.bar.time,
    exitAt: exit.bar.time,
    spotEntry: setup.entry,
    spotStop: setup.stopLoss,
    ...(setup.target1 === undefined ? {} : { spotTarget1: setup.target1 }),
    ...(setup.target !== undefined ? { spotTarget: setup.target } : {}),
    ...(parts ? { parts: parts.map((part) => ({ at: part.fill.bar.time, spot: part.fill.spot, reason: part.reason, lots: part.lots })) } : {}),
    spotAtEntry: entry.spot,
    spotAtExit: exit.spot,
    exitReason: reason,
    ...(partial ? { target1At: partial.bar.time } : {}),
    optionType: setup.side === 'BUY' ? 'CE' : 'PE',
    strike: Math.round(entry.spot / step) * step,
    points: round((out - entry.spot) * (setup.side === 'BUY' ? 1 : -1)),
  };
}

function dayRanges(minutes: Bar[]): Map<string, { high: number; low: number }> {
  const out = new Map<string, { high: number; low: number }>();
  for (const { time, high, low } of minutes) {
    const { day } = istClock(time);
    const range = out.get(day);
    out.set(day, range ? { high: Math.max(range.high, high), low: Math.min(range.low, low) } : { high, low });
  }
  return out;
}

const optionOf = ({ optionType: type, strike, entryAt: time }: BacktestTrade, expiry: string): OptionAt => (
  { type, strike, expiry, time }
);

/** Runs one backtest. Only used by the backtest process (src/india-backtest.ts). It reads prices and never trades. */
@Injectable()
export class BacktestRunner {
  private readonly logger = new Logger(BacktestRunner.name);
  /** Wait before a failed request is tried again. */
  retryMs = 2_000;

  constructor(
    @InjectModel(Backtest.name, INDIA_CONNECTION) private readonly backtests: Model<Backtest>,
    @InjectModel(BacktestTrades.name, INDIA_CONNECTION) private readonly tradeRows: Model<BacktestTrades>,
    @InjectModel(BrokerAccount.name, INDIA_CONNECTION) private readonly accounts: Model<BrokerAccount>,
    private readonly brokers: BrokerRegistry,
    private readonly upstox: UpstoxIndex,
    private readonly config: ConfigService,
  ) {}

  async run(id: string): Promise<void> {
    const running = { _id: id, status: 'RUNNING' as const };
    const job = await this.backtests.findOne(running).exec();
    if (!job) return;
    const heartbeat = setInterval(() => {
      void this.backtests.updateOne(running, { $set: { heartbeatAt: new Date() } }).exec().catch(() => undefined);
    }, HEARTBEAT_MS);
    try {
      const { trades, ...result } = await this.calculate(job);
      // An earlier try may have stopped after this step.
      await this.tradeRows.deleteMany({ backtestId: id }).exec();
      for (const [item, list] of trades.entries()) await this.tradeRows.create({ backtestId: id, item, trades: list });
      const { matchedCount } = await this.backtests.updateOne(running, ended('DONE', { ...result, progress: 100 })).exec();
      if (!matchedCount) await this.tradeRows.deleteMany({ backtestId: id }).exec(); // cancelled in the last moment
    } catch (error) {
      if (error instanceof CancelledError) return;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Backtest ${id}: ${message}`);
      await this.backtests.updateOne(running, ended('FAILED', { error: message.slice(0, 500) })).exec();
    } finally {
      clearInterval(heartbeat);
    }
  }

  /** The indices one after another. Strategies on the same index share its candles and option prices. */
  private async calculate(job: BacktestDocument) {
    const items = itemsOf(job);
    const strategies = items.map(({ strategyId }) => {
      const strategy = findStrategy(strategyId);
      if (!strategy) throw new Error('A strategy of this backtest no longer exists.');
      return strategy;
    });
    const call = this.caller(job.ownerId);
    const vix = job.unit === 'POINTS' ? await this.vix(job) : null;
    const results = items.map(() => ({ setups: 0, unfinished: 0, trades: [] as BacktestTrade[], lotSize: undefined as number | undefined }));
    const underlyings = [...new Set(items.map((item) => item.underlying as Underlying))];

    for (const [position, underlying] of underlyings.entries()) {
      /** `part`: how much of this index is done, 0 to 1. */
      const progress = (part: number) => this.progress(job, (100 * (position + part)) / underlyings.length);
      const own = items.flatMap((item, i) => (item.underlying === underlying ? [{ item, strategy: strategies[i], result: results[i] }] : []));
      const lookback = Math.max(LOOKBACK_DAYS, ...own.map(({ strategy }) => strategy.lookbackDays ?? 0));
      const minutes = await this.minutes(job, underlying, call, progress, lookback);
      const byDay = new Map<string, Bar[]>();
      for (const bar of minutes) {
        const { day } = istClock(bar.time);
        if (day < job.from) continue;
        if (!byDay.has(day)) byDay.set(day, []);
        byDay.get(day)!.push(bar);
      }
      if (!byDay.size) throw new Error('There are no index candles for these dates.');

      const last = minutes[minutes.length - 1].close;
      const today = istClock(Date.now() / 1000).day;
      const lotSize = job.unit === 'POINTS'
        ? await this.publicLotSize(underlying, last, today) : (await call((_, broker) => broker.atmOption(underlying, last, 'CE', today))).lotSize;
      const quantity = job.lots * (lotSize ?? 0);

      const candles = new Map(own.map(({ item }) => [item.timeframe, [] as Bar[]]));
      for (const timeframe of candles.keys()) candles.set(timeframe, groupMinutes(minutes, timeframe));
      const tradingDays = new Set(minutes.map((bar) => istClock(bar.time).day));
      const ranges = dayRanges(minutes);

      const days = [...byDay.keys()].sort();
      for (const [index, day] of days.entries()) {
        const before = ranges.get([...tradingDays].filter((one) => one < day).at(-1) ?? '');
        const prices: DayPrices = new Map();
        for (const { item, strategy, result } of own) {
          const entered: Entered[] = [];
          const found = tradesOn(strategy, underlying, day, tradingDays) ? runDay(
            strategy, { slBufferPoints: item.slBufferPoints, ...optionsOf(item) }, candles.get(item.timeframe)!, byDay.get(day)!, item.timeframe, day,
            strategy.lookbackDays ?? LOOKBACK_DAYS, item, job.lots,
          ) : [];
          for (const { setup, result: followed } of found) {
            result.setups += 1;
            if (followed === 'NO_DATA') result.unfinished += 1;
            else if (followed) entered.push({ setup, ...followed });
          }
          const rows = entered.map((trade) => ({
            ...describe(trade, underlying), ...(before ? { previousHigh: before.high, previousLow: before.low } : {}),
          }));
          if (job.unit === 'RUPEES') {
            if (rows.length) await this.price(entered, rows, day, underlying, quantity, call, prices);
          } else for (const [i, row] of rows.entries()) this.estimate(entered[i], row, underlying, quantity, vix!, tradingDays);
          for (const row of rows) {
            if (row.entryPrice === undefined) continue;
            const option = optionOf(row, nearestExpiry(underlying, day, tradingDays));
            const volatility = impliedVolatility(option, row.spotAtEntry, row.entryPrice);
            const at = (level: number) => optionPremium(option, level, volatility);
            row.stopPremium = at(row.spotStop);
            if (row.spotTarget !== undefined) row.targetPremium = at(row.spotTarget);
            if (row.spotTarget1 !== undefined) row.target1Premium = at(row.spotTarget1);
          }
          result.trades.push(...rows);
          result.lotSize = lotSize;
        }
        await progress(0.2 + (0.8 * (index + 1)) / days.length);
      }
    }
    const sum = (key: 'setups' | 'unfinished') => results.reduce((total, result) => total + result[key], 0);
    return {
      items: items.map((item, i) => {
        const { setups, unfinished, trades, lotSize } = results[i];
        return { ...item, lotSize, ...summarize(setups, trades, unfinished, job.unit) };
      }),
      ...summarize(sum('setups'), results.flatMap(({ trades }) => trades), sum('unfinished'), job.unit),
      trades: results.map(({ trades }) => trades),
    };
  }

  /** India VIX for any minute: the last one known then. */
  private async vix(job: BacktestDocument): Promise<(time: number) => number> {
    const bars: Bar[] = [];
    // A few days earlier, so that the first minutes have one too.
    for (let start = shiftDay(job.from, -7); start <= job.to; start = shiftDay(start, CHUNK_DAYS)) {
      const end = shiftDay(start, CHUNK_DAYS - 1);
      bars.push(...await this.retry(() => this.upstox.vix(start, end < job.to ? end : job.to)));
    }
    if (!bars.length) throw new Error('There are no India VIX prices for these dates.');
    return (time) => {
      let low = 0;
      let high = bars.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (bars[middle].time <= time) low = middle;
        else high = middle - 1;
      }
      return bars[low].open;
    };
  }

  /** Adds what the option would have cost by calculation, and the result for `quantity` after charges. */
  private estimate(
    trade: Entered, row: BacktestTrade, underlying: Underlying, quantity: number,
    vix: (time: number) => number, tradingDays: Set<string>,
  ): void {
    const option = optionOf(row, nearestExpiry(underlying, istClock(row.entryAt).day, tradingDays));
    const priceAt = ({ bar: { time }, spot }: Fill) =>
      optionPremium({ ...option, time }, spot, volatilityFromVix(underlying, vix(time)));
    const sold = salesOf(trade);
    const prices = sold.map(({ fill }) => priceAt(fill));
    row.entryPrice = priceAt(trade.entry);
    this.setPrices(row, trade, sold, prices);
    if (!quantity) return;
    const bought = row.entryPrice * quantity;
    const sales = orderValues(sold, prices, quantity);
    row.quantity = quantity;
    row.charges = optionCharges(underlying, bought, sales);
    row.estimate = round(sales.reduce((sum, value) => sum + value, 0) - bought - row.charges);
  }

  /** `exitPrice` is the last sale, or the average when the trade was sold in parts (each price is then in `parts`). */
  private setPrices(row: BacktestTrade, trade: Entered, sold: Array<{ share: number }>, prices: number[]): void {
    row.exitPrice = trade.parts
      ? round(prices.reduce((sum, price, i) => sum + price * sold[i].share, 0)) : prices[prices.length - 1];
    if (trade.partial && !trade.parts && prices.length > 1) row.target1Price = prices[0];
    row.parts?.forEach((part, i) => { part.price = prices[i]; });
  }

  /** The lot size without a login, from the broker's public instrument file. Only an estimate needs it, so it may be missing. */
  private async publicLotSize(underlying: Underlying, spot: number, today: string): Promise<number | undefined> {
    try {
      const [{ id }] = this.brokers.list();
      return (await this.brokers.get(id).atmOption(underlying, spot, 'CE', today)).lotSize;
    } catch (error) {
      this.logger.warn(`No lot size for ${underlying}: ${String(error)}`);
      return undefined;
    }
  }

  /** Adds what the option really cost to `rows`. Each rolling series is fetched at most once for a day: `series` keeps it. */
  private async price(
    entered: Entered[], rows: BacktestTrade[], day: string, underlying: Underlying, quantity: number, call: Call,
    series: DayPrices,
  ): Promise<void> {
    const step = STRIKE_STEP[underlying];
    const load = async (type: OptionType, offset: number) => {
      const key = `${type}${offset}`;
      let bars = series.get(key);
      if (!bars) {
        const rows = await call((credentials, broker) => broker.optionHistory!(credentials, underlying, type, offset, day));
        bars = new Map(rows.map((bar) => [bar.time, bar]));
        series.set(key, bars);
      }
      return bars;
    };
    /** The series follow the index (ATM, ATM+1, …), so find the one that held our strike in that minute. */
    const priceAt = async (type: OptionType, strike: number, fill: Fill) => {
      const atm = (await load(type, 0)).get(fill.bar.time);
      if (!atm) return undefined;
      const offset = Math.round((strike - atm.strike) / step);
      if (Math.abs(offset) > 10) return undefined;
      const bar = offset === 0 ? atm : (await load(type, offset)).get(fill.bar.time);
      return bar?.strike === strike ? optionPrice(bar, fill, type) : undefined;
    };

    for (const [i, row] of rows.entries()) {
      const { optionType, strike } = row;
      row.quantity = quantity;
      const entryPrice = await priceAt(optionType, strike, entered[i].entry);
      if (entryPrice === undefined) continue;
      const sold = salesOf(entered[i]);
      const prices: number[] = [];
      // The last sale first: without its price the others are not needed.
      for (const { fill } of [...sold].reverse()) {
        const price = await priceAt(optionType, strike, fill);
        if (price === undefined) break;
        prices.unshift(price);
      }
      if (prices.length < sold.length) continue;
      const bought = entryPrice * quantity;
      const sales = orderValues(sold, prices, quantity);
      row.entryPrice = entryPrice;
      this.setPrices(row, entered[i], sold, prices);
      row.charges = optionCharges(underlying, bought, sales);
      row.net = round(sales.reduce((sum, value) => sum + value, 0) - bought - row.charges);
    }
  }

  /** One-minute index candles, with the days before the start that a strategy needs to look back on. */
  private async minutes(
    job: BacktestDocument, underlying: Underlying, call: Call, progress: (part: number) => Promise<void>,
    lookback: number,
  ): Promise<Bar[]> {
    const from = shiftDay(job.from, -lookback);
    const out: Bar[] = [];
    let done = 0;
    for (let start = from; start <= job.to; start = shiftDay(start, CHUNK_DAYS)) {
      const end = shiftDay(start, CHUNK_DAYS - 1);
      const to = end < job.to ? end : job.to;
      out.push(...await (this.upstox.configured()
        ? this.retry(() => this.upstox.minutes(underlying, start, to))
        : call((credentials, broker) => broker.indexHistory!(credentials, underlying, 1, start, to))));
      done += 1;
      await progress(Math.min(0.2, done / 100));
    }
    return out;
  }

  /** Failures that can pass by themselves (busy server, network) are tried again. */
  private async retry<T>(work: () => Promise<T>, givesUp: (error: unknown) => Promise<boolean> = async () => false): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        if (attempt >= TRIES || (await givesUp(error))) throw error;
        await new Promise((resolve) => setTimeout(resolve, this.retryMs * attempt));
      }
    }
  }

  /** Also how a cancel is noticed: the backtest is then no longer RUNNING. */
  private async progress(job: BacktestDocument, value: number) {
    const { matchedCount } = await this.backtests.updateOne(
      { _id: job._id, status: 'RUNNING' },
      { $set: { progress: Math.min(99, Math.round(value)), heartbeatAt: new Date() } },
    ).exec();
    if (!matchedCount) throw new CancelledError();
  }

  /**
   * The worker may renew the token during a long run, or the user may connect again, so the login is read
   * again for every request.
   */
  private caller(ownerId: string): Call {
    const account = async () => {
      const row = await this.accounts.findOne({ ownerId }).lean().exec();
      if (!row) throw new Error('The broker was disconnected.');
      return row;
    };
    return async (work) => {
      let used = '';
      return this.retry(async () => {
        const row = await account();
        used = row.tokenCipher;
        const accessToken = decrypt(row.tokenCipher, indiaEncryptionKey(this.config));
        return work({ clientId: row.clientId, accessToken }, this.brokers.get(row.brokerId));
      }, async (error) => error instanceof BrokerAuthError && (await account()).tokenCipher === used);
    };
  }
}
