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
import { Bar, Setup } from '../strategy/strategy.types';
import { Backtest, BacktestDocument, ended } from './backtest.schema';
import { optionCharges } from './charges';
import { impliedVolatility, nearestExpiry, OptionAt, optionPremium, tradesOn, volatilityFromVix } from './premium';
import { BacktestTrade, round, summarize } from './report';
import { Fill, FollowedTrade, groupMinutes, optionPrice, runDay } from './simulate';
import { UpstoxIndex } from './upstox-index';

/** Upstox sends at most one month of one-minute candles at once, Dhan 90 days. */
const CHUNK_DAYS = 28;
const HEARTBEAT_MS = 10_000;
const TRIES = 4;

type Entered = FollowedTrade & { setup: Setup };
type Call = <T>(work: (credentials: BrokerCredentials, broker: BrokerAdapter) => Promise<T>) => Promise<T>;

class CancelledError extends Error {}

const shiftDay = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The trade as the index saw it. */
function describe({ setup, entry, partial, exit, reason }: Entered, underlying: Underlying): BacktestTrade {
  const out = partial ? (partial.spot + exit.spot) / 2 : exit.spot;
  const step = STRIKE_STEP[underlying];
  return {
    side: setup.side,
    entryAt: entry.bar.time,
    exitAt: exit.bar.time,
    spotEntry: setup.entry,
    spotStop: setup.stopLoss,
    ...(setup.target1 === undefined ? {} : { spotTarget1: setup.target1 }),
    spotTarget: setup.target,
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
      const result = await this.calculate(job);
      await this.backtests.updateOne(running, ended('DONE', { ...result, progress: 100 })).exec();
    } catch (error) {
      if (error instanceof CancelledError) return;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Backtest ${id}: ${message}`);
      await this.backtests.updateOne(running, ended('FAILED', { error: message.slice(0, 500) })).exec();
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async calculate(job: BacktestDocument) {
    const underlying = job.underlying as Underlying;
    const strategy = findStrategy(job.strategyId);
    if (!strategy) throw new Error('This strategy no longer exists.');
    const call = this.caller(job.ownerId);

    const minutes = await this.minutes(job, call);
    const candles = groupMinutes(minutes, job.timeframe);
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

    const tradingDays = new Set(minutes.map((bar) => istClock(bar.time).day));
    const ranges = dayRanges(minutes);
    const vix = job.unit === 'POINTS' ? await this.vix(job) : null;

    let setups = 0;
    let unfinished = 0;
    const trades: BacktestTrade[] = [];
    const days = [...byDay.keys()].sort();
    for (const [index, day] of days.entries()) {
      const entered: Entered[] = [];
      const found = tradesOn(strategy, underlying, day, tradingDays) ? runDay(
        strategy, { slBufferPoints: job.slBufferPoints }, candles, byDay.get(day)!, job.timeframe, day, LOOKBACK_DAYS,
      ) : [];
      for (const { setup, result } of found) {
        setups += 1;
        if (result === 'NO_DATA') unfinished += 1;
        else if (result) entered.push({ setup, ...result });
      }
      const before = ranges.get([...tradingDays].filter((one) => one < day).at(-1) ?? '');
      const rows = entered.map((trade) => ({
        ...describe(trade, underlying), ...(before ? { previousHigh: before.high, previousLow: before.low } : {}),
      }));
      const quantity = job.lots * (lotSize ?? 0);
      if (job.unit === 'RUPEES') {
        if (rows.length) await this.price(entered, rows, day, underlying, quantity, call);
      } else for (const [i, row] of rows.entries()) this.estimate(entered[i], row, underlying, quantity, vix!, tradingDays);
      for (const row of rows) {
        if (row.entryPrice === undefined) continue;
        const option = optionOf(row, nearestExpiry(underlying, day, tradingDays));
        const volatility = impliedVolatility(option, row.spotAtEntry, row.entryPrice);
        const at = (level: number) => optionPremium(option, level, volatility);
        row.stopPremium = at(row.spotStop);
        row.targetPremium = at(row.spotTarget);
        if (row.spotTarget1 !== undefined) row.target1Premium = at(row.spotTarget1);
      }
      trades.push(...rows);
      await this.progress(job, 20 + (80 * (index + 1)) / days.length);
    }
    return { lotSize, trades, ...summarize(setups, trades, unfinished, job.unit) };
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
    { entry, partial, exit }: Entered, row: BacktestTrade, underlying: Underlying, quantity: number,
    vix: (time: number) => number, tradingDays: Set<string>,
  ): void {
    const option = optionOf(row, nearestExpiry(underlying, istClock(row.entryAt).day, tradingDays));
    const priceAt = ({ bar: { time }, spot }: Fill) =>
      optionPremium({ ...option, time }, spot, volatilityFromVix(underlying, vix(time)));
    row.entryPrice = priceAt(entry);
    row.exitPrice = priceAt(exit);
    if (partial) row.target1Price = priceAt(partial);
    if (!quantity) return;
    const bought = row.entryPrice * quantity;
    const sales = row.target1Price === undefined
      ? [row.exitPrice * quantity] : [row.target1Price * (quantity / 2), row.exitPrice * (quantity / 2)];
    row.quantity = quantity;
    row.charges = optionCharges(underlying, bought, sales);
    row.estimate = round(sales.reduce((sum, value) => sum + value, 0) - bought - row.charges);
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

  /** Adds what the option really cost to `rows`. Each rolling series is fetched at most once for a day. */
  private async price(
    entered: Entered[], rows: BacktestTrade[], day: string, underlying: Underlying, quantity: number, call: Call,
  ): Promise<void> {
    const step = STRIKE_STEP[underlying];
    const series = new Map<string, Map<number, OptionBar>>();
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
      const { entry, partial, exit } = entered[i];
      const { optionType, strike } = row;
      row.quantity = quantity;
      const entryPrice = await priceAt(optionType, strike, entry);
      const exitPrice = entryPrice === undefined ? undefined : await priceAt(optionType, strike, exit);
      const target1Price = partial && exitPrice !== undefined ? await priceAt(optionType, strike, partial) : undefined;
      if (entryPrice !== undefined && exitPrice !== undefined && (!partial || target1Price !== undefined)) {
        const bought = entryPrice * quantity;
        const sales = target1Price === undefined
          ? [exitPrice * quantity] : [target1Price * (quantity / 2), exitPrice * (quantity / 2)];
        const charges = optionCharges(underlying, bought, sales);
        const net = round(sales.reduce((sum, value) => sum + value, 0) - bought - charges);
        Object.assign(row, { entryPrice, exitPrice, charges, net }, target1Price === undefined ? {} : { target1Price });
      }
    }
  }

  /** One-minute index candles, with the days before the start that a strategy needs to look back on. */
  private async minutes(job: BacktestDocument, call: Call): Promise<Bar[]> {
    const underlying = job.underlying as Underlying;
    const from = shiftDay(job.from, -LOOKBACK_DAYS);
    const out: Bar[] = [];
    let done = 0;
    for (let start = from; start <= job.to; start = shiftDay(start, CHUNK_DAYS)) {
      const end = shiftDay(start, CHUNK_DAYS - 1);
      const to = end < job.to ? end : job.to;
      out.push(...await (this.upstox.configured()
        ? this.retry(() => this.upstox.minutes(underlying, start, to))
        : call((credentials, broker) => broker.indexHistory!(credentials, underlying, 1, start, to))));
      done += 1;
      await this.progress(job, Math.min(20, done));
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
