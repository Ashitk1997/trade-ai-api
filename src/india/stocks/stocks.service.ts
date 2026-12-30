import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { AlertAccessService } from '../alerts/alert-access.service';
import { AlertSender } from '../alerts/alert-sender.service';
import { AlertChannel } from '../alerts/alert.schemas';
import { UpstoxIndex } from '../backtest/upstox-index';
import { INDIA_CONNECTION } from '../india-database.module';
import type { Bar } from '../strategy/strategy.types';
import { NIFTY_500 } from './nifty500';
import { pickStocks, pickYears, signalsTable, stockFile, watchTable, yearsTable } from './stock-export';
import { timeframeName } from './stock-messages';
import { DAY_TF, groupBars, isSplit, longBars, MONTH_TF, PAGE_TIMEFRAMES, STOCK_TIMEFRAMES, stockLines, YEAR_TF, type StockYear } from './stock-rules';
import { Row, StockAlert, StockBoard, StockCandles, StockSignal, StockStars, StockState } from './stock.schemas';
import { ExportStocksDto, SaveStockAlertDto, StarStockDto } from './stocks.dto';

const CHART_BARS = 120;
const RECENT_SIGNALS = 60;

/** The Nifty 500 page. Reads only what the worker saved; nothing here asks Upstox. */
@Injectable()
export class StocksService {
  constructor(
    @InjectModel(StockCandles.name, INDIA_CONNECTION) private readonly candles: Model<StockCandles>,
    @InjectModel(StockBoard.name, INDIA_CONNECTION) private readonly boards: Model<StockBoard>,
    @InjectModel(StockState.name, INDIA_CONNECTION) private readonly state: Model<StockState>,
    @InjectModel(StockSignal.name, INDIA_CONNECTION) private readonly signals: Model<StockSignal>,
    @InjectModel(StockAlert.name, INDIA_CONNECTION) private readonly alerts: Model<StockAlert>,
    @InjectModel(StockStars.name, INDIA_CONNECTION) private readonly stars: Model<StockStars>,
    @InjectModel(AlertChannel.name, INDIA_CONNECTION) private readonly channels: Model<AlertChannel>,
    private readonly access: AlertAccessService,
    private readonly sender: AlertSender,
    private readonly upstox: UpstoxIndex,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  /** Without the plan the page says what it is, without stocks or signals. */
  async overview(ownerId: string, timeframe: number) {
    assertTimeframe(timeframe, PAGE_TIMEFRAMES);
    const planAllowed = (await this.access.check(ownerId)) !== false;
    const [state, board, alerts, stars, channel, recent] = await Promise.all([
      this.state.findOne({ key: 'state' }).lean().exec(),
      planAllowed ? this.boards.findOne({ timeframe }).lean().exec() : null,
      this.alerts.find({ ownerId }).lean().exec(),
      this.stars.findOne({ ownerId }).lean().exec(),
      this.channels.findOne({ ownerId }).lean().exec(),
      planAllowed ? this.signals.find({ timeframe }).sort({ barTime: -1, symbol: 1 }).limit(RECENT_SIGNALS).lean().exec() : [],
    ]);
    const list = state?.list?.length ? state.list : NIFTY_500;
    const views = new Map((board?.rows ?? []).map((row) => [row.symbol, row]));
    const years = new Map((board?.years ?? []).map((row) => [row.symbol, row]));
    const prices = new Map((state?.prices ?? []).map(([symbol, price, previous]) => [symbol, { price, previous }]));
    return {
      planAllowed, upstoxConfigured: this.upstox.configured(), telegramConfigured: this.sender.configured(),
      timeframes: [...PAGE_TIMEFRAMES], timeframe,
      barTime: board?.barTime ?? 0, updatedAt: board?.updatedAt ?? 0, pricesAt: state?.pricesAt ?? 0,
      loading: { loaded: state?.loaded ?? 0, total: state?.total || list.length, error: state?.error ?? '' },
      defaultChatId: channel?.telegramChatId ?? '',
      stars: stars?.symbols ?? [],
      alerts: STOCK_TIMEFRAMES.map((tf) => {
        const row = alerts.find((one) => one.timeframe === tf);
        return {
          timeframe: tf, enabled: row?.enabled ?? false, withSell: row?.withSell ?? false, starredOnly: row?.starredOnly ?? false,
          telegramChatId: row?.telegramChatId ?? '', lastError: row?.lastError ?? '',
        };
      }),
      stocks: planAllowed ? list.map(([symbol, , name, industry]) => {
        const quote = prices.get(symbol);
        const year = years.get(symbol);
        const price = quote?.price ?? views.get(symbol)?.close ?? year?.close;
        return {
          symbol, name, industry, price,
          ...(quote?.previous ? { changePercent: Math.round((quote.price / quote.previous - 1) * 10_000) / 100 } : {}),
          view: views.get(symbol) ?? null,
          // On the day of a split the older prices do not fit until they are read again.
          ...(year && price !== undefined && !(quote?.previous && isSplit(quote.price / quote.previous)) ? { year: yearNow(year, price) } : {}),
        };
      }) : [],
      signals: recent.map(({ symbol, side, barTime, entry, stopLoss, parts, exitReason, exitPrice, exitTime, percent, open, seeded }) => ({
        symbol, side, barTime, entry, stopLoss, parts, exitReason, exitPrice, exitTime, percent, open, seeded,
      })),
    };
  }

  /** What the page lists, with the same filters, as a PDF or CSV. */
  async export(ownerId: string, { format, list, filter = 'all', search, industry, sort, ...query }: ExportStocksDto) {
    await this.access.assertAllowed(ownerId);
    const timeframe = Number(query.timeframe);
    const { stocks, signals, stars, barTime } = await this.overview(ownerId, timeframe);
    const years = timeframe === YEAR_TF;
    const now = Math.floor(Date.now() / 1000);
    const table = list === 'signals' ? signalsTable(signals, { timeframe, now })
      : years ? yearsTable(pickYears(stocks, filter, stars, search, industry, sort), { barTime, filter, search, industry, now })
        : watchTable(pickStocks(stocks, filter, stars, search, industry), { timeframe, barTime, filter, search, industry, now });
    if (!table.rows.length) throw new BadRequestException(list === 'signals' ? 'There is no signal to download yet.' : 'No stock matches these filters.');
    return stockFile(table, format, now);
  }

  /** The newest candles with the cloud, and the signals on them. */
  async chart(ownerId: string, symbol: string, timeframe: number) {
    assertTimeframe(timeframe);
    await this.access.assertAllowed(ownerId);
    const [row, signals] = await Promise.all([
      this.candles.findOne({ symbol }).lean().exec(),
      this.signals.find({ symbol, timeframe }).sort({ barTime: -1 }).limit(10).lean().exec(),
    ]);
    if (!row) throw new NotFoundException('There are no candles of this stock yet.');
    const read = (rows: Row[]): Bar[] => rows.map(([time, open, high, low, close]) => ({ time, open, high, low, close }));
    const join = (before: Bar[], today: Bar[]) => [...before.filter((bar) => !today.length || bar.time < today[0].time), ...today];
    const today = read(row.today);
    const bars = timeframe === DAY_TF ? read(row.d1)
      : timeframe > DAY_TF ? longBars(read((timeframe === MONTH_TF ? row.mo1 : row.w1) ?? []), read(row.d1), timeframe)
        : timeframe === 15 ? join(read(row.m15), today) : groupBars(join(read(row.m30), groupBars(today, 30)), timeframe);
    const lines = stockLines(bars);
    const from = Math.max(0, bars.length - CHART_BARS);
    const value = (one: number) => (Number.isFinite(one) ? Math.round(one * 100) / 100 : null);
    return {
      symbol, timeframe,
      candles: bars.slice(from).map((bar, k) => ({
        ...bar, conversion: value(lines.conversion[from + k]), base: value(lines.base[from + k]),
        cloudA: value(lines.cloudA[from + k]), cloudB: value(lines.cloudB[from + k]),
      })),
      signals: signals.map(({ side, barTime, entry, stopLoss, exitTime, exitPrice, exitReason, percent, open }) => ({
        side, barTime, entry, stopLoss, exitTime, exitPrice, exitReason, percent, open,
      })),
    };
  }

  /** Only the fields sent change. Switched on, it starts with the next candle that closes. */
  async saveAlert(ownerId: string, { timeframe, ...body }: SaveStockAlertDto) {
    const before = await this.alerts.findOne({ ownerId, timeframe }).lean().exec();
    if (body.enabled) await this.access.assertAllowed(ownerId);
    // These alerts only exist on Telegram.
    if (body.enabled) await this.rules?.assertTelegram(ownerId);
    await this.rules?.assertChat(ownerId, body.telegramChatId, before?.telegramChatId);
    const set: Partial<StockAlert> = { ...body, lastError: '' };
    if (body.enabled && !before?.enabled) {
      const board = await this.boards.findOne({ timeframe }).select('barTime').lean().exec();
      Object.assign(set, { since: board?.barTime ?? 0, lastBarTime: board?.barTime ?? 0 });
    }
    await this.alerts.updateOne(
      { ownerId, timeframe }, { $set: set, $setOnInsert: { ...(body.enabled ? {} : { enabled: false, since: 0 }) } }, { upsert: true },
    ).exec();
    return { ok: true };
  }

  async star(ownerId: string, { symbol, starred }: StarStockDto) {
    if (starred) {
      const state = await this.state.findOne({ key: 'state' }).select('list').lean().exec();
      const list = state?.list?.length ? state.list : NIFTY_500;
      if (!list.some(([one]) => one === symbol)) throw new BadRequestException('This stock is not in the Nifty 500.');
    }
    await this.stars.updateOne({ ownerId }, starred ? { $addToSet: { symbols: symbol } } : { $pull: { symbols: symbol } }, { upsert: true }).exec();
    return { symbol, starred };
  }
}

/** The results of the years at the price of now. */
function yearNow({ base, years, high, low }: StockYear, price: number) {
  const top = Math.max(high, price);
  const bottom = Math.min(low, price);
  const percent = (from: number) => Math.round((price / from - 1) * 10_000) / 100;
  return { ...(base ? { change: percent(base) } : {}), years, high: top, low: bottom, fromHigh: percent(top), fromLow: percent(bottom) };
}

function assertTimeframe(timeframe: number, allowed: readonly number[] = STOCK_TIMEFRAMES): void {
  if (!allowed.includes(timeframe)) throw new BadRequestException(`Pick ${allowed.map(timeframeName).join(', ')}.`);
}
