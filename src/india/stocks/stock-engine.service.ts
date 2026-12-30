import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { TELEGRAM_OFF } from '../../access/strategy-access.util';
import { AlertAccessService } from '../alerts/alert-access.service';
import { AlertSender } from '../alerts/alert-sender.service';
import { AlertChannel } from '../alerts/alert.schemas';
import { UpstoxIndex } from '../backtest/upstox-index';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock, isSessionOpen, SESSION_CLOSE, SESSION_OPEN } from '../market/session';
import type { Bar } from '../strategy/strategy.types';
import { NIFTY_500, StockInfo } from './nifty500';
import { stockDigest, StockEvents } from './stock-messages';
import {
  DAY_TF, followStock, groupBars, lastClosedStockBar, longBars, MONTH_TF, newStockTrade, periodClose, periodStart, priceFactor, runningTrade, splitToday,
  STOCK_TIMEFRAMES, stockLines, StockTrade, StockView, stockView, StockYear, stockYear, tradePercent, YEAR_TF,
} from './stock-rules';
import {
  Row, StockAlert, StockAlertDocument, StockBoard, StockCandles, StockSignal, StockSignalDocument, StockStars, StockState,
} from './stock.schemas';

const LIST_URL = 'https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv';
const WEEK_S = 7 * 86_400;
/** Seconds into a minute before the finished one is asked for. */
const MINUTE_DELAY = 4;
/** After this many lost minutes today's candles are read again from Upstox. */
const LOST_MINUTES = 3;
/** Yesterday's candles are at Upstox by then. */
const LOAD_FROM = (7 * 60 + 30) * 60;
const KEEP = { m15: 400, m30: 640, d1: 420 };
const DAYS = { m15: 27, m30: 80, d1: 580 };
/** Weeks and months go back this far; they are read again after `LONG_DAYS`, long before the day candles stop covering the rest. */
const WEEKS_BACK_DAYS = 5 * 365;
const MONTHS_FROM = '2010-01-01';
const LONG_DAYS = 28;
/** Candles announced late are not news any more. */
const FRESH_S = 15 * 60;
/** A week or month that ended on a holiday closes on the next trading day. */
const FRESH_LONG_S = 5 * 86_400;
const PLAN_CHECK_MS = 60_000;

interface Stock {
  symbol: string;
  key: string;
  day: string;
  m15: Bar[];
  m30: Bar[];
  d1: Bar[];
  w1: Bar[];
  mo1: Bar[];
  longDay: string;
  today: Bar[];
  /** Today's candles are complete up to here (epoch seconds). */
  todayTo: number;
}

const toRow = ({ time, open, high, low, close }: Bar): Row => [time, open, high, low, close];
const toBar = ([time, open, high, low, close]: Row): Bar => ({ time, open, high, low, close });
const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const breathe = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Nifty 500 watch and alerts (Ichimoku Cloud), in the India worker. Never places an order. One request a minute reads
 * the last minute of all stocks; the finished days are read once a day, slowly, because the same Upstox token serves
 * the index strategies. Signals are found once and shared by all users.
 */
@Injectable()
export class StockEngineService {
  private readonly logger = new Logger(StockEngineService.name);
  private stocks = new Map<string, Stock>();
  private ready = false;
  private running = false;
  private loading = false;
  private minuteAt = 0;
  private listTriedAt = 0;
  /** No price request before this moment: a holiday, or the last one failed. */
  private quietUntil = 0;
  private readonly done = new Map<number, number>();
  /** What the page of the years was made from last. */
  private yearsOf = '';
  /** Wait between history requests, slower while the market is open. Tests set it to 0. */
  gapMs = { closed: 1_000, open: 2_000 };

  constructor(
    @InjectModel(StockCandles.name, INDIA_CONNECTION) private readonly candles: Model<StockCandles>,
    @InjectModel(StockBoard.name, INDIA_CONNECTION) private readonly boards: Model<StockBoard>,
    @InjectModel(StockState.name, INDIA_CONNECTION) private readonly state: Model<StockState>,
    @InjectModel(StockSignal.name, INDIA_CONNECTION) private readonly signals: Model<StockSignal>,
    @InjectModel(StockAlert.name, INDIA_CONNECTION) private readonly alerts: Model<StockAlert>,
    @InjectModel(StockStars.name, INDIA_CONNECTION) private readonly stars: Model<StockStars>,
    @InjectModel(AlertChannel.name, INDIA_CONNECTION) private readonly channels: Model<AlertChannel>,
    private readonly upstox: UpstoxIndex,
    private readonly access: AlertAccessService,
    private readonly sender: AlertSender,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  async prepare(): Promise<void> {
    await Promise.all([
      this.candles.init(), this.boards.init(), this.state.init(), this.signals.init(), this.alerts.init(), this.stars.init(),
    ]);
  }

  /** Called every second; a pass still running is not started again. `now` is epoch seconds. */
  async tick(now = Date.now() / 1000): Promise<void> {
    if (this.running || !this.upstox.configured()) return;
    this.running = true;
    try {
      if (!this.ready) await this.restore(now);
      await this.refreshList(now);
      void this.load(now).catch((error) => this.logger.warn(`Stock candles: ${String(error)}`));
      await this.readMinute(now);
      for (const timeframe of STOCK_TIMEFRAMES) await this.closeCandle(timeframe, now);
      await this.saveYears(now);
    } finally {
      this.running = false;
    }
  }

  // ---- stock list -------------------------------------------------------------------------------------------------

  private async restore(now: number): Promise<void> {
    const state = await this.state.findOne({ key: 'state' }).lean().exec();
    this.listTriedAt = state?.listAt ?? 0;
    this.setList(state?.list?.length ? state.list : NIFTY_500);
    const midnight = istClock(now).midnight;
    for await (const row of this.candles.find().lean().cursor()) {
      const stock = this.stocks.get(row.symbol);
      if (!stock) continue;
      // Minutes lost while the worker was away are read again from Upstox.
      const today = row.todayTo >= Math.min(now - 120, midnight + SESSION_CLOSE);
      Object.assign(stock, {
        day: row.day, m15: row.m15.map(toBar), m30: row.m30.map(toBar), d1: row.d1.map(toBar),
        w1: (row.w1 ?? []).map(toBar), mo1: (row.mo1 ?? []).map(toBar), longDay: row.longDay ?? '',
        today: today ? row.today.map(toBar) : [], todayTo: today ? row.todayTo : 0,
      });
    }
    for (const board of await this.boards.find().select('timeframe barTime').lean().exec()) this.done.set(board.timeframe, board.barTime);
    this.ready = true;
  }

  private setList(list: StockInfo[]): void {
    this.stocks = new Map(list.map(([symbol, isin]) => [symbol, this.stocks.get(symbol) ?? {
      symbol, key: `NSE_EQ|${isin}`, day: '', m15: [], m30: [], d1: [], w1: [], mo1: [], longDay: '', today: [], todayTo: 0,
    }]));
  }

  /** NSE changes the index twice a year. Asked once a week, outside the session; the old list stays when it fails. */
  private async refreshList(now: number): Promise<void> {
    const { seconds } = istClock(now);
    if (now - this.listTriedAt < WEEK_S || (seconds >= SESSION_OPEN && seconds < SESSION_CLOSE)) return;
    this.listTriedAt = now;
    let list: StockInfo[] | undefined;
    try {
      const response = await fetch(LIST_URL, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20_000) });
      if (response.ok) list = parseStockList(await response.text());
    } catch (error) {
      this.logger.warn(`NSE stock list: ${String(error)}`);
    }
    await this.setState({ listAt: now, ...(list ? { list } : {}) });
    if (!list) return;
    this.setList(list);
    // A stock that left the index is not followed any more.
    await this.signals.updateMany({ open: true, symbol: { $nin: list.map(([symbol]) => symbol) } }, { $set: { open: false } }).exec();
  }

  private setState(fields: Partial<StockState>) {
    return this.state.updateOne({ key: 'state' }, { $set: fields }, { upsert: true }).exec();
  }

  // ---- candles ----------------------------------------------------------------------------------------------------

  /** Stocks whose finished days, or whose candles of today after an outage, still have to be read. */
  private waiting(now: number): Stock[] {
    const { day, seconds, weekday } = istClock(now);
    const loadDay = seconds >= LOAD_FROM && weekday !== 0 && weekday !== 6;
    return [...this.stocks.values()].filter((stock) => !stock.day || !stock.longDay || (loadDay && stock.day !== day) || this.lacksToday(stock, now));
  }

  /** Only once prices of today have arrived: on a holiday there is nothing to read again. */
  private lacksToday(stock: Stock, now: number): boolean {
    const { midnight } = istClock(now);
    return this.minuteAt > midnight && stock.todayTo <= midnight;
  }

  /** Reads what is missing, one request at a time. */
  async load(now: number): Promise<void> {
    if (this.loading) return;
    const waiting = this.waiting(now);
    if (!waiting.length) return;
    this.loading = true;
    const started = Date.now();
    const clock = () => now + (Date.now() - started) / 1000;
    const { day, midnight } = istClock(now);
    let failed = 0;
    let error = '';
    try {
      for (const [index, stock] of waiting.entries()) {
        try {
          if (stock.day !== day) await this.loadHistory(stock, day, clock);
          else if (!stock.longDay) {
            Object.assign(stock, await this.readLong(stock, day, clock));
            await this.seed(stock, now, true);
          }
          if (this.lacksToday(stock, now)) {
            const to = Math.min(Math.floor(clock() / 60) * 60, midnight + SESSION_CLOSE);
            const bars = await this.upstox.stockToday(stock.key);
            stock.today = groupBars(bars.filter((bar) => bar.time >= midnight), 15);
            stock.todayTo = to;
            await this.pause(clock());
          }
          await this.save(stock);
        } catch (problem) {
          failed += 1;
          error = problem instanceof Error ? problem.message : String(problem);
          await this.pause(clock());
          // Not one stock's problem (login, limit): try again later instead of 500 times.
          if (failed >= 10 && failed > index / 2) break;
        }
        if (index % 20 === 0) await this.progress('');
      }
    } finally {
      await this.progress(failed ? `${failed} stocks could not be read: ${error}`.slice(0, 200) : '').catch(() => undefined);
      if (failed) await new Promise((resolve) => setTimeout(resolve, this.gapMs.closed * 60));
      this.loading = false;
    }
  }

  private progress(error: string) {
    const all = [...this.stocks.values()];
    return this.setState({ loaded: all.filter((stock) => stock.day && stock.longDay).length, total: all.length, error });
  }

  private pause(now: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, isSessionOpen(now) ? this.gapMs.open : this.gapMs.closed));
  }

  /** Weeks and months up to yesterday, the one still forming included. */
  private async readLong(stock: Stock, day: string, clock: () => number): Promise<Pick<Stock, 'w1' | 'mo1' | 'longDay'>> {
    const read = async (candle: 'week' | 'month', from: string) => {
      const bars = await this.upstox.stockHistory(stock.key, candle, from, shiftDay(day, -1));
      await this.pause(clock());
      return bars.map((bar) => ({ ...bar, time: istClock(bar.time).midnight }));
    };
    return { w1: await read('week', shiftDay(day, -WEEKS_BACK_DAYS)), mo1: await read('month', MONTHS_FROM), longDay: day };
  }

  private async loadHistory(stock: Stock, day: string, clock: () => number): Promise<void> {
    const to = shiftDay(day, -1);
    const read = async (candle: 15 | 30 | 'day', days: number) => {
      const bars = await this.upstox.stockHistory(stock.key, candle, shiftDay(day, -days), to);
      await this.pause(clock());
      return candle === 'day' ? bars.map((bar) => ({ ...bar, time: istClock(bar.time).midnight })) : groupBars(bars, candle);
    };
    const d1 = await read('day', DAYS.d1);
    const m30 = await read(30, DAYS.m30);
    const m15 = await read(15, DAYS.m15);
    const factor = priceFactor(stock.d1, d1);
    const long = factor !== 1 || !stock.longDay || stock.longDay <= shiftDay(day, -LONG_DAYS) ? await this.readLong(stock, day, clock) : {};
    const first = !stock.longDay;
    if (factor !== 1) await this.adjust(stock.symbol, factor);
    Object.assign(stock, long);
    // Days Upstox does not have yet stay as they were built here.
    const merge = (before: Bar[], after: Bar[], keep: number) => {
      const last = after[after.length - 1]?.time ?? 0;
      return [...after, ...(factor === 1 ? before.filter((bar) => bar.time > last) : [])].slice(-keep);
    };
    const seen = stock.today.filter((bar) => istClock(bar.time).day !== day);
    stock.m15 = merge([...stock.m15, ...seen], m15, KEEP.m15);
    stock.m30 = merge([...stock.m30, ...groupBars(seen, 30)], m30, KEEP.m30);
    stock.d1 = merge(stock.d1, d1, KEEP.d1);
    stock.today = stock.today.filter((bar) => istClock(bar.time).day === day);
    stock.day = day;
    await this.seed(stock, clock(), first);
  }

  /** After a split or bonus the open signals follow the new prices, and so do the weeks and months shown until the next one closes. */
  private async adjust(symbol: string, factor: number): Promise<void> {
    for (const signal of await this.signals.find({ symbol, open: true }).exec()) {
      await this.signals.updateOne({ _id: signal._id }, {
        $set: {
          entry: signal.entry * factor, stopLoss: signal.stopLoss * factor,
          parts: signal.parts.map((part) => ({ ...part, price: part.price * factor })),
        },
      }).exec();
    }
    const long = { timeframe: { $gt: DAY_TF } };
    const scale = (fields: string[]) => ({ $mul: Object.fromEntries(fields.map((field) => [`rows.$[row].${field}`, factor])) });
    await this.boards.updateMany(long, scale(['close', 'conversion', 'base', 'cloudTop', 'cloudBottom']), { arrayFilters: [{ 'row.symbol': symbol }] }).exec();
    await this.boards.updateMany(long, scale(['signal.entry', 'signal.stopLoss']), {
      arrayFilters: [{ 'row.symbol': symbol, 'row.signal': { $exists: true } }],
    }).exec();
  }

  /** The first time a stock is read, the signals already running are taken over without an alert. */
  private async seed(stock: Stock, now: number, first: boolean): Promise<void> {
    for (const timeframe of STOCK_TIMEFRAMES) {
      if (await this.signals.exists({ symbol: stock.symbol, timeframe }).exec()) continue;
      const trade = runningTrade(this.finished(stock, timeframe, now));
      if (!trade) continue;
      // A week or month that ended on a holiday and has not been closed yet: closeCandle announces its signal.
      const closing = trade.barTime === trade.readTo && trade.barTime > (this.done.get(timeframe) ?? 0);
      if (timeframe > DAY_TF && !first && closing) continue;
      await this.signals.updateOne(
        { symbol: stock.symbol, timeframe, barTime: trade.barTime }, { $setOnInsert: { ...trade, open: true, seeded: true } }, { upsert: true },
      ).exec();
    }
  }

  private save(stock: Stock) {
    const { symbol, day, todayTo, longDay } = stock;
    return this.candles.updateOne({ symbol }, {
      $set: {
        day, todayTo, longDay, m15: stock.m15.map(toRow), m30: stock.m30.map(toRow), d1: stock.d1.map(toRow), w1: stock.w1.map(toRow),
        mo1: stock.mo1.map(toRow), today: stock.today.map(toRow),
      },
    }, { upsert: true }).exec();
  }

  /** Candles of a timeframe, the finished days and (with `today`) those of today. */
  private barsOf(stock: Stock, timeframe: number, today = true): Bar[] {
    if (timeframe === DAY_TF) return stock.d1;
    if (timeframe > DAY_TF) return longBars(timeframe === MONTH_TF ? stock.mo1 : stock.w1, stock.d1, timeframe);
    const live = today ? stock.today : [];
    if (timeframe === 15) return [...stock.m15, ...live];
    return groupBars([...stock.m30, ...groupBars(live, 30)], timeframe);
  }

  /** The candles before today; of weeks and months those before the current one. */
  private finished(stock: Stock, timeframe: number, now: number): Bar[] {
    const bars = this.barsOf(stock, timeframe, false);
    return timeframe > DAY_TF ? bars.filter((bar) => bar.time < periodStart(now, timeframe)) : bars;
  }

  /** The minute that just ended, of all stocks in one request. */
  private async readMinute(now: number): Promise<void> {
    const { seconds, midnight, weekday } = istClock(now);
    // After the close once more, so a worker started in the evening has the day too.
    const minute = Math.min(Math.floor(now / 60) * 60, midnight + SESSION_CLOSE);
    if (weekday === 0 || weekday === 6 || seconds < SESSION_OPEN + 60) return;
    if (now < this.quietUntil || now - minute < MINUTE_DELAY || this.minuteAt >= minute) return;
    const list = [...this.stocks.values()];
    let quotes: Awaited<ReturnType<UpstoxIndex['stockMinutes']>>;
    try {
      quotes = await this.upstox.stockMinutes(list.map((stock) => stock.key));
    } catch (error) {
      this.logger.warn(`Stock prices: ${error instanceof Error ? error.message : String(error)}`);
      this.quietUntil = now + 5;
      return;
    }
    const opened = midnight + SESSION_OPEN;
    const traded = [...quotes.values()].some(({ candles }) => candles.some((bar) => bar.time >= opened));
    if (!traded) {
      // Holiday, or no trade yet: nothing to build, and no reason to ask every second.
      this.quietUntil = now + (seconds < SESSION_OPEN + 600 ? 20 : 600);
      return;
    }
    for (const stock of list) {
      const from = stock.todayTo > midnight ? stock.todayTo : this.minuteAt > opened ? 0 : opened;
      if (stock.todayTo <= midnight) stock.today = [];
      // Too much was missed (start of the worker, an outage): load() reads today's candles again.
      if (!from || minute - from > (LOST_MINUTES + 1) * 60) {
        stock.today = [];
        stock.todayTo = 0;
        continue;
      }
      for (const bar of quotes.get(stock.key)?.candles ?? []) {
        if (bar.time < from || bar.time >= minute || bar.time >= midnight + SESSION_CLOSE) continue;
        const [grouped] = groupBars([bar], 15);
        const last = stock.today[stock.today.length - 1];
        if (!grouped) continue;
        if (last?.time === grouped.time) {
          last.high = Math.max(last.high, bar.high);
          last.low = Math.min(last.low, bar.low);
          last.close = bar.close;
        } else stock.today.push(grouped);
      }
      stock.todayTo = minute;
    }
    this.minuteAt = minute;
    await this.setState({
      pricesAt: now,
      prices: list.flatMap((stock) => {
        const price = quotes.get(stock.key)?.price;
        const previous = (stock.d1.at(-1)?.time === midnight ? stock.d1.at(-2) : stock.d1.at(-1))?.close;
        return price === undefined ? [] : [[stock.symbol, price, previous ?? 0] as [string, number, number]];
      }),
    });
  }

  // ---- signals ----------------------------------------------------------------------------------------------------

  private async closeCandle(timeframe: number, now: number): Promise<void> {
    const due = lastClosedStockBar(now - MINUTE_DELAY, timeframe);
    const { midnight } = istClock(now);
    if (!this.done.has(timeframe)) await this.firstBoard(timeframe, now);
    if (due === null || due <= (this.done.get(timeframe) ?? 0) || this.minuteAt < midnight) return;
    const long = timeframe > DAY_TF;
    const end = long ? periodClose(due, timeframe) : timeframe === DAY_TF ? midnight + SESSION_CLOSE : Math.min(due + timeframe * 60, midnight + SESSION_CLOSE);
    const list = [...this.stocks.values()];
    // The last minute of the candle must have been read; for a week or month that ends today, the day candle.
    if (long ? end > midnight && this.done.get(DAY_TF) !== midnight : this.minuteAt < end) return;
    // After a start, wait until most stocks have their candles again.
    const { day } = istClock(now);
    const complete = list.filter((stock) => (long ? stock.day === day && stock.longDay : stock.day && (timeframe === DAY_TF || stock.todayTo >= end))).length;
    if (complete < list.length * 0.98 && (this.loading || now - end < FRESH_S || complete < list.length / 2)) return;
    if (timeframe === DAY_TF && (now < this.quietUntil || !(await this.readDay(list, midnight, now)))) return;
    const events = await this.evaluate(timeframe, due, now, now - end < (long ? FRESH_LONG_S : FRESH_S) || timeframe === DAY_TF);
    this.done.set(timeframe, due);
    if (timeframe === 15 || timeframe === DAY_TF) {
      await this.candles.bulkWrite(list.map((stock) => ({
        updateOne: {
          filter: { symbol: stock.symbol },
          update: { $set: { today: stock.today.map(toRow), todayTo: stock.todayTo, ...(timeframe === DAY_TF ? { d1: stock.d1.map(toRow) } : {}) } },
          upsert: true,
        },
      })), { ordered: false });
    }
    await this.announce(timeframe, due, end, events);
  }

  /** Today's day candle of all stocks, once it no longer moves. False when it could not be read. */
  private async readDay(list: Stock[], midnight: number, now: number): Promise<boolean> {
    try {
      const quotes = await this.upstox.stockDays(list.map((stock) => stock.key));
      for (const stock of list) {
        const bar = quotes.get(stock.key)?.candles.find((one) => one.time >= midnight);
        if (bar) stock.d1 = [...stock.d1.filter((one) => one.time < midnight), { ...bar, time: midnight }].slice(-KEEP.d1);
      }
      return true;
    } catch (error) {
      this.logger.warn(`Stock day candles: ${error instanceof Error ? error.message : String(error)}`);
      this.quietUntil = now + 30;
      return false;
    }
  }

  /** Before the first candle closes here, the page shows the finished days. */
  private async firstBoard(timeframe: number, now: number): Promise<void> {
    const list = [...this.stocks.values()];
    if (this.loading || !list.some((stock) => stock.d1.length)) return;
    const last = Math.max(0, ...list.map((stock) => this.finished(stock, timeframe, now).at(-1)?.time ?? 0));
    if (!last) return;
    await this.evaluate(timeframe, last, now, false);
    this.done.set(timeframe, last);
  }

  /** The page of the years: once the history of the day is read, and again with today's day candle. */
  private async saveYears(now: number): Promise<void> {
    const list = [...this.stocks.values()].filter((stock) => stock.d1.length && stock.longDay);
    const { day, midnight } = istClock(now);
    const key = `${day} ${list.filter((stock) => stock.day === day).length} ${list.length} ${this.done.get(DAY_TF) ?? 0}`;
    if (this.loading || !list.length || key === this.yearsOf) return;
    this.yearsOf = key;
    const years = list.filter((stock) => !splitToday(stock.d1, midnight))
      .map((stock) => stockYear(stock.symbol, this.barsOf(stock, MONTH_TF), stock.d1, now))
      .filter((row): row is StockYear => row !== null);
    const barTime = Math.max(...list.map((stock) => stock.d1[stock.d1.length - 1].time));
    await this.boards.updateOne({ timeframe: YEAR_TF }, { $set: { barTime, updatedAt: now, rows: [], years } }, { upsert: true }).exec();
  }

  /** Follows the open signals, finds new ones (`fresh`), and saves the board of the timeframe. */
  private async evaluate(timeframe: number, due: number, now: number, fresh: boolean): Promise<StockEvents> {
    const events: StockEvents = { entries: [], exits: [] };
    const open = new Map((await this.signals.find({ timeframe, open: true }).exec()).map((signal) => [signal.symbol, signal]));
    const { midnight } = istClock(now);
    const rows: StockView[] = [];
    let count = 0;
    for (const stock of this.stocks.values()) {
      if ((count += 1) % 40 === 0) await breathe(); // the paper trades run in this process too
      const bars = this.barsOf(stock, timeframe).filter((bar) => bar.time <= due);
      // Split or bonus today: the older prices are adjusted by tomorrow, until then the candles do not fit together.
      if (!bars.length || splitToday(timeframe > DAY_TF ? stock.d1 : bars, midnight)) continue;
      const lines = stockLines(bars);
      const signal = open.get(stock.symbol);
      let current: StockTrade | null = null;
      if (signal) {
        current = followStock(signal.toObject(), bars, lines);
        if (current.readTo !== signal.readTo) {
          const saved = await this.saveSignal(signal, current);
          if (current.exitReason) events.exits.push(saved);
        }
      }
      // The candle that ends a signal can start the opposite one.
      if ((!current || current.exitReason) && fresh && bars[bars.length - 1].time === due) {
        const next = newStockTrade(bars, lines);
        if (next) {
          current = next;
          const result = await this.signals.updateOne(
            { symbol: stock.symbol, timeframe, barTime: current.barTime }, { $setOnInsert: { ...current, open: true, seeded: false } }, { upsert: true },
          ).exec();
          if (result.upsertedCount) events.entries.push({ ...current, symbol: stock.symbol, timeframe, open: true, seeded: false });
        }
      }
      const view = stockView(stock.symbol, bars, lines, current);
      if (view) rows.push(view);
    }
    await this.boards.updateOne({ timeframe }, { $set: { barTime: due, updatedAt: now, rows } }, { upsert: true }).exec();
    return events;
  }

  private async saveSignal(signal: StockSignalDocument, trade: StockTrade): Promise<StockSignal> {
    const { parts, readTo, exitReason, exitPrice, exitTime } = trade;
    const set = {
      parts, readTo,
      ...(exitReason ? { exitReason, exitPrice, exitTime, open: false, percent: tradePercent(trade, exitPrice!) } : {}),
    };
    await this.signals.updateOne({ _id: signal._id, open: true }, { $set: set }).exec();
    return { ...signal.toObject(), ...set };
  }

  // ---- Telegram ---------------------------------------------------------------------------------------------------

  /** One digest per user for the closed candle. Claimed before it is sent, so a restart never sends it twice. */
  private async announce(timeframe: number, due: number, closedAt: number, events: StockEvents): Promise<void> {
    if (!events.entries.length && !events.exits.length) return;
    for (const row of await this.alerts.find({ timeframe, enabled: true }).exec()) {
      const claimed = await this.alerts.updateOne({ _id: row._id, lastBarTime: { $lt: due } }, { $set: { lastBarTime: due } }).exec();
      if (!claimed.modifiedCount) continue;
      try {
        await this.send(row, closedAt, events);
      } catch (error) {
        this.logger.warn(`Stock alert ${String(row._id)}: ${String(error)}`);
      }
    }
  }

  private async send(row: StockAlertDocument, closedAt: number, events: StockEvents): Promise<void> {
    const problem = async (lastError: string) => {
      if (row.lastError !== lastError) await this.alerts.updateOne({ _id: row._id }, { $set: { lastError } }).exec();
    };
    const allowed = await this.access.check(row.ownerId, PLAN_CHECK_MS);
    if (!allowed) {
      await problem(allowed === null ? 'Your plan could not be checked, so this alert was not sent.' : 'Your plan does not include India strategy alerts.');
      return;
    }
    if (this.rules && !(await this.rules.telegram(row.ownerId))) {
      await problem(TELEGRAM_OFF);
      return;
    }
    const starred = row.starredOnly
      ? new Set((await this.stars.findOne({ ownerId: row.ownerId }).lean().exec())?.symbols ?? []) : null;
    const wanted = (signal: StockSignal) => (row.withSell || signal.side === 'BUY') && (!starred || starred.has(signal.symbol));
    // Exits only of signals whose entry this user could have been sent.
    const known = (signal: StockSignal) => wanted(signal) && !signal.seeded && signal.barTime > row.since;
    const messages = stockDigest(row.timeframe, closedAt, {
      entries: events.entries.filter(wanted),
      exits: events.exits.filter(known),
    });
    if (!messages.length) return;
    const chat = row.telegramChatId || (await this.channels.findOne({ ownerId: row.ownerId }).lean().exec())?.telegramChatId || '';
    if (!chat) {
      await problem('Add a Telegram chat ID to receive these alerts.');
      return;
    }
    let sent = true;
    for (const message of messages) sent = (await this.sender.send(chat, message)) && sent;
    await problem(sent ? '' : 'The last Telegram message could not be sent. Check the chat ID and that the bot is in the chat.');
  }
}

/** NSE's CSV (Company Name, Industry, Symbol, Series, ISIN Code); undefined when it is not the whole list. */
export function parseStockList(csv: string): StockInfo[] | undefined {
  const rows = csv.trim().split(/\r?\n/).slice(1).map((line) => line.split(',')).filter((cells) => cells.length >= 5);
  const list = rows.map((cells): StockInfo => {
    const [industry, symbol, , isin] = cells.slice(-4).map((cell) => cell.trim());
    return [symbol, isin, cells.slice(0, -4).join(',').replace(/"/g, '').trim(), industry];
  }).filter(([symbol, isin]) => /^[A-Z0-9&_-]+$/.test(symbol) && /^IN[A-Z0-9]{10}$/.test(isin));
  return list.length >= 450 && list.length <= 520 ? list.slice(0, 500) : undefined;
}
