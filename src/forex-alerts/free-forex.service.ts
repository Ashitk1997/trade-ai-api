import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { isForexWeekend, isGoldClosed, serverOffsetFrom, ServerOffset, toServerBars } from '../strategies/free-bars.util';
import { PublicMarketBarsService } from '../strategies/public-market-bars.service';
import { PriceBar } from '../strategies/strategy.types';
import { isMarketOpen, Tick } from './forex-alert-rules';
import { ForexBarSnapshot, ForexFeedState, ForexFreeMinute } from './free-forex.schemas';

const GOLD = 'XAUUSD';
const POLL_MS = 5_000;
const CLOSED_POLL_S = 30;
/** Minutes that were not watched for longer than this break the history: a high or a low may be missing. */
const MAX_GAP_S = 300;
const KEEP_S = 60 * 86_400;
const STALE_S = 60;
const YAHOO_STALE_S = 180;
const BARS_CACHE_MS = 20_000;
const ERROR_CACHE_MS = 30_000;
const TICK_CACHE_MS = 2_000;
const SNAPSHOT_MAX_BARS = 2_500;
const SNAPSHOT_SAVE_MS = 10 * 60_000;

type Minute = { time: number; open?: number; high?: number; low?: number; close?: number };
type Quote = Tick & { at: number };
type SwissquoteFeed = Array<{ ts?: number; spreadProfilePrices?: Array<{ spreadProfile?: string; bid?: number; ask?: number }> }>;

/**
 * Free prices for the forex alerts, used only while the owner's MT5 account is not available. Live bid and ask come
 * from Swissquote's public quotes (Yahoo for BTCUSD, which Swissquote does not have). Candles of the pairs come from
 * Yahoo. Yahoo's gold is a delayed futures price, so gold candles are built here from the live price, minute by
 * minute, all the time, on top of the last candles read from MT5.
 */
@Injectable()
export class FreeForexService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FreeForexService.name);
  private timer?: NodeJS.Timeout;
  private collecting = false;
  private lastCollect = 0;
  private lastWarn = 0;
  private loaded?: Promise<void>;
  private minutes: Minute[] = [];
  private readonly snapshots = new Map<number, { bars: PriceBar[]; savedAt: number }>();
  private seenOffset?: { offsetSec: number; at: number };
  private readonly quotes = new Map<string, { until: number; value: Promise<Quote> }>();
  private readonly candles = new Map<string, { until: number; maxBars: number; value: Promise<PriceBar[]> }>();
  /** The clock in ms (a field so tests can set it). */
  now = () => Date.now();

  constructor(
    @InjectModel(ForexFreeMinute.name) private readonly minuteRows: Model<ForexFreeMinute>,
    @InjectModel(ForexBarSnapshot.name) private readonly snapshotRows: Model<ForexBarSnapshot>,
    @InjectModel(ForexFeedState.name) private readonly state: Model<ForexFeedState>,
    private readonly yahoo: PublicMarketBarsService,
  ) {}

  enabled(): boolean {
    return process.env.FOREX_FREE_DATA !== 'off';
  }

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.FOREX_ALERTS_DISABLED === 'true' || !this.enabled()) return;
    this.timer = setInterval(() => void this.collect().catch((error) => this.warn(`Free gold price: ${message(error)}`)), POLL_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ── Prices ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** The live bid and ask. Fails when the price is old, so nothing is decided on it. */
  async tick(symbol: string): Promise<Tick> {
    const { bid, ask } = await this.quote(symbol);
    return { bid, ask };
  }

  private quote(symbol: string): Promise<Quote> {
    const known = this.quotes.get(symbol);
    if (known && known.until > this.now()) return known.value;
    const value = this.readQuote(symbol);
    this.quotes.set(symbol, { until: this.now() + TICK_CACHE_MS, value });
    return value;
  }

  private async readQuote(symbol: string): Promise<Quote> {
    if (symbol === 'BTCUSD') return this.yahooQuote(symbol);
    try {
      return await this.swissquote(symbol);
    } catch (error) {
      // Never for gold: Yahoo has only the futures price.
      if (symbol === GOLD) throw error;
      return this.yahooQuote(symbol);
    }
  }

  private async swissquote(symbol: string): Promise<Quote> {
    const feed = await this.fetchSwissquote(`${symbol.slice(0, 3)}/${symbol.slice(3)}`);
    const newest = [...feed].sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0))[0];
    const prices = newest?.spreadProfilePrices ?? [];
    const price = prices.find((row) => row.spreadProfile === 'standard') ?? prices.find((row) => row.spreadProfile === 'premium') ?? prices[0];
    const at = Math.floor((newest?.ts ?? 0) / 1000);
    if (!price || !(Number(price.bid) > 0) || !(Number(price.ask) >= Number(price.bid))) throw new Error(`No free ${symbol} price.`);
    if (this.now() / 1000 - at > STALE_S) throw new StalePrice(`The free ${symbol} price is not moving (market closed?).`);
    return { bid: Number(price.bid), ask: Number(price.ask), at };
  }

  /** The provider's answer (a field so tests can give their own). */
  fetchSwissquote = async (pair: string): Promise<SwissquoteFeed> => {
    const response = await fetch(`https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${pair}`, {
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) throw new Error(`Free price refused (HTTP ${response.status}).`);
    const feed = (await response.json()) as SwissquoteFeed;
    return Array.isArray(feed) ? feed : [];
  };

  /** Yahoo gives one price, no bid and ask. */
  private async yahooQuote(symbol: string): Promise<Quote> {
    const { price, at } = await this.yahoo.latestPrice(symbol);
    if (this.now() / 1000 - at > YAHOO_STALE_S) throw new StalePrice(`The free ${symbol} price is old.`);
    return { bid: price, ask: price, at };
  }

  // ── Candles ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** Candles as MT5 gives them (server time, newest last with the forming one). */
  async bars(symbol: string, periodSec: number, maxBars: number): Promise<PriceBar[]> {
    await this.load();
    if (symbol === GOLD) return this.goldBars(periodSec, maxBars);
    const key = `${symbol}:${periodSec}`;
    const known = this.candles.get(key);
    if (known && known.until > this.now() && known.maxBars >= maxBars) return (await known.value).slice(-maxBars);
    const wanted = Math.max(maxBars, 300);
    const toTime = Math.floor(this.now() / 1000);
    const value = this.yahoo.history(symbol, periodSec, {
      // Twice the span and some days more: weekends have no candles.
      fromTime: toTime - wanted * periodSec * 2 - 5 * 86_400, toTime, maxBars: wanted,
    }, this.offset());
    const entry = { until: this.now() + BARS_CACHE_MS, maxBars: wanted, value };
    this.candles.set(key, entry);
    try {
      return (await value).slice(-maxBars);
    } catch (error) {
      entry.until = this.now() + ERROR_CACHE_MS;
      throw error;
    }
  }

  private goldBars(periodSec: number, maxBars: number): PriceBar[] {
    const nowSec = this.now() / 1000;
    const rows = this.minutes;
    const last = rows[rows.length - 1];
    if (!last || nowSec - last.time > MAX_GAP_S) throw new Error('The free gold price is not available now.');
    let start = rows.length - 1;
    while (start > 0 && rows[start].time - rows[start - 1].time <= MAX_GAP_S) start -= 1;
    const offsetAt = this.offset();
    const watchedFrom = rows[start].time + offsetAt(rows[start].time);
    const own = toServerBars(
      rows.slice(start).filter((row): row is Required<Minute> => row.open !== undefined), periodSec, offsetAt,
    );
    const saved = this.snapshots.get(periodSec)?.bars ?? [];
    const savedEnd = saved.length ? saved[saved.length - 1].time + periodSec : 0;
    // Only whole candles: MT5's own ones as long as the watched minutes follow them without a hole.
    const bars = savedEnd >= watchedFrom
      ? [...saved, ...own.filter((bar) => bar.time >= savedEnd)]
      : own.filter((bar) => bar.time >= watchedFrom);
    const needed = Math.min(maxBars, periodSec >= 86_400 ? 20 : 200);
    if (bars.length < needed) {
      throw new Error(`Free gold candles are still being collected (${bars.length} of ${needed}). Connect the owner's MT5 account to start at once.`);
    }
    return bars.slice(-maxBars);
  }

  private offset(): ServerOffset {
    return serverOffsetFrom(this.seenOffset);
  }

  /** Keeps what MT5 gave: its server clock, and the closed gold candles for the time MT5 is lost. */
  async remember(symbol: string, periodSec: number, bars: PriceBar[]): Promise<void> {
    await this.load();
    const nowMs = this.now();
    const newest = bars[bars.length - 1];
    if (newest?.timeUtc) {
      const offsetSec = Math.round((newest.time - newest.timeUtc) / 1800) * 1800;
      const changed = this.seenOffset?.offsetSec !== offsetSec;
      if (changed || newest.timeUtc - this.seenOffset!.at > 86_400) {
        this.seenOffset = { offsetSec, at: newest.timeUtc };
        await this.state.updateOne({ key: 'server-clock' }, { $set: this.seenOffset }, { upsert: true }).exec();
      }
    }
    if (symbol !== GOLD || bars.length < 20) return;
    const closed = bars.slice(0, -1).map(({ time, timeUtc, open, high, low, close }) => ({ time, timeUtc, open, high, low, close }));
    const known = this.snapshots.get(periodSec);
    const older = known && known.bars.length && known.bars[known.bars.length - 1].time >= closed[0].time
      ? known.bars.filter((bar) => bar.time < closed[0].time) : [];
    const merged = [...older, ...closed].slice(-SNAPSHOT_MAX_BARS);
    const save = !known || nowMs - known.savedAt >= SNAPSHOT_SAVE_MS;
    this.snapshots.set(periodSec, { bars: merged, savedAt: save ? nowMs : known.savedAt });
    if (!save) return;
    await this.snapshotRows.updateOne(
      { symbol, periodSec }, { $set: { bars: merged.map((bar) => [bar.time, bar.open, bar.high, bar.low, bar.close]) } }, { upsert: true },
    ).exec();
  }

  // ── Collecting gold minutes ─────────────────────────────────────────────────────────────────────────────────

  /** One look at the gold price; runs all the time, so the candles are ready when MT5 is lost. */
  async collect(): Promise<void> {
    const nowSec = Math.floor(this.now() / 1000);
    if (this.collecting || (!isMarketOpen(nowSec) && nowSec - this.lastCollect < CLOSED_POLL_S)) return;
    this.collecting = true;
    this.lastCollect = nowSec;
    try {
      await this.load();
      let price: number | undefined;
      try {
        price = (await this.quote(GOLD)).bid;
      } catch (error) {
        // No new price is normal only while gold is closed; otherwise the minute is left out and shows as a hole.
        if (!(error instanceof StalePrice) || !isGoldClosed(nowSec)) throw error;
      }
      await this.addMinute(Math.floor(nowSec / 60) * 60, isForexWeekend(nowSec) ? undefined : price);
    } finally {
      this.collecting = false;
    }
  }

  private async addMinute(time: number, price?: number): Promise<void> {
    let row = this.minutes[this.minutes.length - 1];
    if (!row || row.time < time) {
      row = { time };
      this.minutes.push(row);
      while (this.minutes.length && this.minutes[0].time < time - KEEP_S) this.minutes.shift();
    } else if (price === undefined) return;
    if (price !== undefined) {
      row.open ??= price;
      row.high = Math.max(row.high ?? price, price);
      row.low = Math.min(row.low ?? price, price);
      row.close = price;
    }
    const { time: at, open, high, low, close } = row;
    const prices = open === undefined ? {} : { open, high, low, close };
    await this.minuteRows.updateOne({ symbol: GOLD, time: at }, { $set: { ...prices, at: new Date(at * 1000) } }, { upsert: true }).exec();
  }

  /** The stored minutes, MT5 candles and clock, read once; again after a failure. */
  private load(): Promise<void> {
    this.loaded ??= this.readStored().catch((error) => {
      this.loaded = undefined;
      throw error;
    });
    return this.loaded;
  }

  private async readStored(): Promise<void> {
    const [rows, snapshots, clock] = await Promise.all([
      this.minuteRows.find({ symbol: GOLD, time: { $gt: this.now() / 1000 - KEEP_S } }).sort({ time: 1 }).lean().exec(),
      this.snapshotRows.find({ symbol: GOLD }).lean().exec(),
      this.state.findOne({ key: 'server-clock' }).lean().exec(),
    ]);
    this.minutes = rows.map(({ time, open, high, low, close }) => (typeof open === 'number' ? { time, open, high, low, close } : { time }));
    if (clock) this.seenOffset = { offsetSec: clock.offsetSec, at: clock.at };
    const offsetAt = this.offset();
    for (const row of snapshots) {
      const bars = row.bars.map(([time, open, high, low, close]) => ({ time, timeUtc: time - offsetAt(time), open, high, low, close }));
      this.snapshots.set(row.periodSec, { bars, savedAt: 0 });
    }
  }

  private warn(text: string) {
    if (this.now() - this.lastWarn < 10 * 60_000) return;
    this.lastWarn = this.now();
    this.logger.warn(text);
  }
}

class StalePrice extends Error {}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
