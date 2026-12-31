import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { STRATEGY_OFF } from '../../access/strategy-access.util';
import { AlertSignal } from '../alerts/alert.schemas';
import { BrokerRegistry } from '../broker/broker.registry';
import { canTradeLive, Underlying, UNDERLYINGS } from '../broker/broker.types';
import { LeaseLockService } from '../../modules/platform/lease-lock.service';
import { INDIA_ENGINE_LEASE } from '../common/engine-lease';
import { IndiaAccessService } from '../common/india-access.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock, lastClosedBarStart } from '../market/session';
import { findStrategy, settingsProblem, STRATEGIES, tradingStrategies } from '../strategy/strategy.registry';
import { optionsOf, TIMEFRAMES } from '../strategy/strategy.types';
import { AccountsService } from './accounts.service';
import { CreateDeploymentDto, PositionHistoryDto, UpdateDeploymentDto } from './dto';
import { buildPositionReport, historyInsights, type HistoryRow, type PositionReport } from './position-report';
import { closedView, orderText, positionSide, premiumLevels, positionView, waitingView } from './positions';
import { Deployment, Trade } from './schemas';

/** History goes back a year; a page holds 50 trades. */
const HISTORY_DAYS = 365;
const HISTORY_PAGE = 50;
/** Live setups that were never bought are shown for a week, so the reason can be read. */
const REFUSED_DAYS = 7;
const REFUSED_REASONS = ['ORDER_REJECTED', 'LIVE_BLOCKED', 'NOT_FILLED'];
/** YYYY-MM-DD moved by `days` calendar days. */
const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const setupKey = (row: { strategyId: string; underlying: string; timeframe: number; barTime: number }) => (
  `${row.strategyId}:${row.underlying}:${row.timeframe}:${row.barTime}`);

/** User actions. They change settings or set a request flag; only EngineService buys and sells. */
@Injectable()
export class TradingService {
  private readonly logger = new Logger(TradingService.name);
  /** Lot size per index and IST day, from the broker's public instrument file, for the waiting setups' capital. */
  private readonly lotSizes = new Map<string, Promise<number | undefined>>();

  constructor(
    @InjectModel(Deployment.name, INDIA_CONNECTION) private readonly deployments: Model<Deployment>,
    @InjectModel(Trade.name, INDIA_CONNECTION) private readonly trades: Model<Trade>,
    @InjectModel(AlertSignal.name, INDIA_CONNECTION) private readonly signals: Model<AlertSignal>,
    private readonly accounts: AccountsService,
    private readonly brokers: BrokerRegistry,
    private readonly access: IndiaAccessService,
    private readonly leases: LeaseLockService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  /** A strategy that needs a plan feature besides India auto trade (India Fusion AI) throws without it. */
  private async assertFeature(ownerId: string, strategyId: string, staff: boolean): Promise<void> {
    const feature = findStrategy(strategyId)?.feature;
    if (!feature || (await this.access.fusionAllowed(ownerId, staff))) return;
    throw new ForbiddenException({
      statusCode: 403,
      code: 'PLAN_FEATURE_REQUIRED',
      feature,
      message: `Your plan does not include ${findStrategy(strategyId)!.name}. Buy the India plan or add-on under Billing.`,
    });
  }

  async overview(ownerId: string, staff = false) {
    const [account, planAllowed, liveAllowed, liveToday, engineLeases, deployments, active, history, stats, fusionAllowed, refused, open] = await Promise.all([
      this.accounts.view(ownerId),
      this.access.check(ownerId, 15_000),
      this.access.liveAllowed(ownerId, 15_000),
      this.trades.aggregate<{ pnl: number; trades: number }>([
        { $match: { ownerId, mode: 'LIVE', status: 'CLOSED', tradingDay: istClock(Date.now() / 1000).day, pnl: { $type: 'number' } } },
        { $group: { _id: null, pnl: { $sum: '$pnl' }, trades: { $sum: 1 } } },
      ]).exec(),
      this.leases.listByPrefix(INDIA_ENGINE_LEASE),
      this.deployments.find({ ownerId }).sort({ createdAt: 1 }).lean().exec(),
      this.trades.find({ ownerId, status: { $in: ['WAITING', 'OPEN'] } }).sort({ createdAt: -1 }).lean().exec(),
      this.trades.find({ ownerId, status: 'CLOSED' }).sort({ exitAt: -1 }).limit(100).lean().exec(),
      this.trades.aggregate<{ _id: string; trades: number; wins: number; pnl: number }>([
        { $match: { ownerId, status: 'CLOSED', pnl: { $type: 'number' } } },
        {
          $group: {
            _id: '$deploymentId',
            trades: { $sum: 1 },
            wins: { $sum: { $cond: [{ $gt: ['$pnl', 0] }, 1, 0] } },
            pnl: { $sum: '$pnl' },
          },
        },
      ]).exec(),
      this.access.fusionAllowed(ownerId, staff, 15_000),
      this.trades.find({
        ownerId, mode: 'LIVE', status: 'CANCELLED', exitReason: { $in: REFUSED_REASONS },
        tradingDay: { $gte: shiftDay(istClock(Date.now() / 1000).day, -REFUSED_DAYS) },
      }, {
        strategyId: 1, underlying: 1, timeframe: 1, side: 1, lots: 1, strike: 1, expiry: 1, exitReason: 1, liveError: 1, updatedAt: 1, mode: 1, status: 1, brokerId: 1, orders: 1,
      }).sort({ createdAt: -1 }).limit(10).lean().exec(),
      this.rules?.of(ownerId),
    ]);
    const shown = (id: string) => open?.allows('INDIA', id) ?? true;
    /** Why a strategy that is switched on trades nothing at all, or undefined. */
    const notTrading = (row: { enabled: boolean; mode?: string; strategyId: string }) => {
      if (!shown(row.strategyId)) return STRATEGY_OFF;
      if (!row.enabled) return undefined;
      if (planAllowed === false) return 'Not trading: your plan does not include India auto trade. Paper trading needs it too, and a free trial does not count.';
      if (!account) return 'Not trading: no broker account is connected.';
      if (row.mode === 'LIVE' && account.tokenExpiresAt.getTime() <= Date.now()) return 'Not trading live: the broker login has ended. Log in again.';
      return undefined;
    };
    const today = istClock(Date.now() / 1000).day;
    return {
      mode: 'PAPER',
      /**
       * Live trading: `allowed` = this user may switch a strategy to LIVE (INDIA_LIVE on the server, and the plan).
       * `server` is the INDIA_LIVE value. The limits come from the broker account.
       */
      live: {
        server: this.access.liveMode(),
        allowed: liveAllowed && (account ? canTradeLive(this.brokers.get(account.brokerId)) : true),
        maxLots: account?.liveMaxLots ?? 2,
        maxDailyLoss: account?.liveMaxDailyLoss ?? 5_000,
        haltedToday: account?.liveHaltedDay === today,
        todayPnl: liveToday[0]?.pnl ?? 0,
        todayTrades: liveToday[0]?.trades ?? 0,
      },
      /** false = the plan has no India auto trade: nothing new can start, open trades are still managed. */
      planAllowed: planAllowed !== false,
      /** Without the plan: what can be bought, for the preview page. */
      ...(planAllowed === false ? { offer: await this.access.offer(ownerId) } : {}),
      /** false = the India worker process is not running, so nothing is traded or closed. */
      engineRunning: engineLeases.some((lease) => lease.expiresAt.getTime() > Date.now()),
      options: {
        brokers: this.brokers.list(account?.brokerId),
        strategies: tradingStrategies().filter(({ id }) => shown(id)).map((
          { id, name, summary, side, timeframes, evenLots, defaultSlBuffer, expiryDayOnly, reverses, entryUntil, feature, noSlBuffer, partExits, configurable, fvgEntries, flips, fixedTarget },
        ) => ({
          id, name, summary, side, timeframes, evenLots, defaultSlBuffer, expiryDayOnly, sellsByLots: Boolean(partExits) && !flips, noTrail: Boolean(partExits), configurable, fvgEntries, fixedTarget,
          reverses: Boolean(reverses), entryUntil: entryUntil ? [...entryUntil] : undefined, noSlBuffer: Boolean(noSlBuffer), feature,
          /** Auto trade only: not in India alerts (India Fusion AI has its own alerts). */
          tradeOnly: !STRATEGIES.some((one) => one.id === id),
          /** Needs a plan feature this user does not have: shown with a lock, cannot be added. */
          locked: Boolean(feature) && !fusionAllowed,
        })),
        underlyings: UNDERLYINGS,
        timeframes: TIMEFRAMES,
      },
      account,
      deployments: deployments.map((row) => ({
        ...row,
        lastError: notTrading(row) ?? row.lastError,
        stats: stats.find((s) => s._id === String(row._id)) ?? { trades: 0, wins: 0, pnl: 0 },
      })),
      active: active.map((trade) => ({ ...trade, ...premiumLevels(trade), orderText: this.orderText(trade) })),
      history,
      /** Live setups of the last week that were not bought, with the broker's reason. */
      refused: refused.map(({ orders, ...trade }) => ({ ...trade, orderText: this.orderText({ ...trade, orders }) })),
      totals: stats.reduce(
        (sum, s) => ({ trades: sum.trades + s.trades, wins: sum.wins + s.wins, pnl: sum.pnl + s.pnl }),
        { trades: 0, wins: 0, pnl: 0 },
      ),
    };
  }

  async create(ownerId: string, input: CreateDeploymentDto, staff = false) {
    const problem = settingsProblem(input.strategyId, input.timeframe, input.lots, input);
    if (problem) throw new BadRequestException(problem);
    await this.rules?.assertStrategy(ownerId, 'INDIA', input.strategyId);
    await this.assertFeature(ownerId, input.strategyId, staff);
    const strategy = findStrategy(input.strategyId);
    const entryUntil = strategy?.entryUntil ? input.entryUntil ?? strategy.entryUntil[0] : undefined;
    try {
      return await this.deployments.create({
        ...input, ...(strategy?.noSlBuffer ? { slBufferPoints: 0 } : {}), entryUntil, ownerId, enabled: false, staff,
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new ConflictException('This strategy is already added for this index and timeframe.');
      }
      throw error;
    }
  }

  async update(ownerId: string, id: string, input: UpdateDeploymentDto, staff = false) {
    const row = await this.findDeployment(ownerId, id);
    const options = optionsOf(input);
    const trailOn = typeof input.trailDistanceR === 'number';
    const trail = input.trailDistanceR === undefined ? {} : {
      trailStartR: trailOn ? input.trailStartR : undefined,
      trailDistanceR: input.trailDistanceR ?? undefined,
      trailRemoveTarget: trailOn && Boolean(input.trailRemoveTarget),
    };
    const problem = input.lots === undefined && input.entryUntil === undefined && !trailOn && !Object.keys(options).length ? null
      : settingsProblem(row.strategyId, row.timeframe, input.lots ?? row.lots, {
        entryUntil: input.entryUntil, ...trail, ...(Object.keys(options).length ? { ...optionsOf(row), ...options } : {}),
      });
    if (problem) throw new BadRequestException(problem);
    if (input.enabled) {
      await this.rules?.assertStrategy(ownerId, 'INDIA', row.strategyId);
      await this.assertFeature(ownerId, row.strategyId, staff);
    }
    row.staff = staff;
    const mode = input.mode ?? row.mode ?? 'PAPER';
    // Stopping a live strategy, or changing its other settings, needs no live access.
    const risksMore = row.mode !== 'LIVE' || input.enabled === true || input.lots !== undefined;
    if (mode === 'LIVE' && risksMore) await this.assertLive(ownerId, input.lots ?? row.lots, row.mode !== 'LIVE' && !input.confirmLive);
    if (input.enabled) await this.access.assertAllowed(ownerId);
    // Start from the next candle: one that closed before the user pressed start is not traded.
    if (input.enabled && !row.enabled) {
      row.lastBarTime = lastClosedBarStart(Date.now() / 1000, row.timeframe) ?? row.lastBarTime;
      row.lastError = '';
    }
    if (input.enabled !== undefined) row.enabled = input.enabled;
    if (input.mode !== undefined) row.mode = input.mode;
    if (input.lots !== undefined) row.lots = input.lots;
    if (input.slBufferPoints !== undefined && !findStrategy(row.strategyId)?.noSlBuffer) row.slBufferPoints = input.slBufferPoints;
    if (input.entryUntil !== undefined) row.entryUntil = input.entryUntil;
    row.set({ ...options, ...trail });
    await row.save();
    if (input.enabled === false) await this.cancelWaiting({ ownerId, deploymentId: id });
    return row;
  }

  /** Open trades of a removed strategy are still managed to their stop, target or square-off. */
  async remove(ownerId: string, id: string) {
    const row = await this.findDeployment(ownerId, id);
    await row.deleteOne();
    await this.cancelWaiting({ ownerId, deploymentId: id });
    return { ok: true };
  }

  async requestClose(ownerId: string, id: string) {
    const matched = isValidObjectId(id)
      ? (await this.trades.updateOne({ _id: id, ownerId, status: 'OPEN' }, { $set: { exitRequested: true } }).exec())
        .matchedCount
      : 0;
    if (!matched) throw new NotFoundException('Open trade not found.');
    return { ok: true };
  }

  /**
   * Cancels setups waiting for entry (one, or all on the paper/live filter). The strategy keeps running and looks for
   * the next setup. A live buy order already sent is not cancelled here: when it fills, the option is sold at once.
   */
  async cancelWaitingSetups(ownerId: string, which: { id?: string; mode?: 'ALL' | 'PAPER' | 'LIVE' }) {
    const filter: Record<string, unknown> = { ownerId, status: 'WAITING' };
    if (which.id !== undefined) {
      if (!isValidObjectId(which.id) || !(await this.trades.exists({ _id: which.id, ownerId, status: 'WAITING' }).exec())) {
        throw new NotFoundException('Waiting setup not found.');
      }
      filter._id = which.id;
    }
    if (which.mode && which.mode !== 'ALL') filter.mode = which.mode;
    const cancelled = await this.trades
      .updateMany({ ...filter, liveStep: { $exists: false } }, { $set: { status: 'CANCELLED', exitReason: 'MANUAL' } })
      .exec();
    const ordered = await this.trades
      .updateMany({ ...filter, liveStep: 'ENTERING', exitRequested: { $ne: true } }, { $set: { exitRequested: true } })
      .exec();
    return { ok: true, cancelled: cancelled.modifiedCount, closing: ordered.modifiedCount };
  }

  /**
   * Positions page, like a broker's: open trades with their profit or loss now, trades closed today, and setups not
   * bought yet. Each has the capital it uses and the estimated brokerage and taxes.
   */
  async positions(ownerId: string) {
    const today = istClock(Date.now() / 1000).day;
    const [rows, closedRows] = await Promise.all([
      this.trades.find({ ownerId, status: { $in: ['WAITING', 'OPEN'] } }).sort({ createdAt: -1 }).lean().exec(),
      this.trades
        .find({ ownerId, status: 'CLOSED', tradingDay: today, entryPrice: { $gt: 0 }, quantity: { $gt: 0 } })
        .sort({ exitAt: -1 }).lean().exec(),
    ]);
    const open = rows.filter((trade) => trade.status === 'OPEN')
      .map((trade) => ({ ...positionView(trade), orderText: this.orderText(trade) }));
    const closed = closedRows.map(closedView);
    const waitingRows = rows.filter((trade) => trade.status === 'WAITING');
    const premiums = await this.setupPremiums(waitingRows);
    const waiting = await Promise.all(waitingRows.map(async (trade) => ({
      ...waitingView(
        trade, premiums.get(setupKey(trade)), await this.lotSize(trade.underlying as Underlying, trade.spotEntry, today),
      ),
      orderText: this.orderText(trade),
    })));

    const round = (value: number) => Math.round(value * 100) / 100;
    const add = <T,>(list: T[], pick: (row: T) => number | undefined) => round(list.reduce((total, row) => total + (pick(row) ?? 0), 0));
    const totals = (list: Array<{ pnl?: number; charges?: number; capital?: number }>) => {
      const pnl = add(list, (row) => row.pnl);
      const charges = add(list, (row) => row.charges);
      return { pnl, charges, netPnl: round(pnl - charges), capital: add(list, (row) => row.capital) };
    };
    const openTotals = totals(open);
    const closedTotals = totals(closed);
    return {
      open,
      closed,
      waiting,
      summary: {
        open: open.length,
        closed: closed.length,
        waiting: waiting.length,
        profitable: open.filter((row) => !row.closing && (row.pnl ?? 0) > 0).length,
        losing: open.filter((row) => !row.closing && (row.pnl ?? 0) < 0).length,
        pnl: openTotals.pnl,
        paperPnl: add(open.filter((row) => row.mode === 'PAPER'), (row) => row.pnl),
        livePnl: add(open.filter((row) => row.mode === 'LIVE'), (row) => row.pnl),
        openTotals,
        closedTotals,
        /** Today: open now plus closed today. */
        day: {
          pnl: round(openTotals.pnl + closedTotals.pnl),
          charges: round(openTotals.charges + closedTotals.charges),
          netPnl: round(openTotals.netPnl + closedTotals.netPnl),
        },
      },
    };
  }

  /**
   * Positions page history: trades closed on IST days `from` to `to` (at most HISTORY_DAYS back), filtered, newest
   * first, HISTORY_PAGE a page. The summary and the day totals cover every matching trade, not only the page.
   */
  async positionHistory(ownerId: string, query: PositionHistoryDto) {
    const { from, to, oldest, all, strategyIds } = await this.historyRows(ownerId, query);
    const round = (value: number) => Math.round(value * 100) / 100;
    const totals = (list: HistoryRow[]) => {
      const pnl = round(list.reduce((sum, row) => sum + (row.pnl ?? 0), 0));
      const charges = round(list.reduce((sum, row) => sum + (row.charges ?? 0), 0));
      return { trades: list.length, wins: list.filter((row) => (row.pnl ?? 0) > 0).length, pnl, charges, netPnl: round(pnl - charges) };
    };
    const byDay = new Map<string, HistoryRow[]>();
    all.forEach((row) => byDay.set(row.tradingDay, [...(byDay.get(row.tradingDay) ?? []), row]));
    const pages = Math.max(1, Math.ceil(all.length / HISTORY_PAGE));
    const page = Math.min(Number(query.page ?? 1), pages);
    const summary = totals(all);
    return {
      from,
      to,
      oldest,
      page,
      pages,
      total: all.length,
      rows: all.slice((page - 1) * HISTORY_PAGE, page * HISTORY_PAGE),
      days: [...byDay.entries()].map(([day, list]) => ({ day, ...totals(list) })),
      summary: { ...summary, winRate: summary.trades ? Math.round((summary.wins / summary.trades) * 100) : 0 },
      insights: historyInsights(all),
      strategies: this.strategyOptions(strategyIds),
    };
  }

  /** The same trades as the history (every page), as a report for the PDF, CSV and Telegram. */
  async positionReport(ownerId: string, query: PositionHistoryDto): Promise<PositionReport> {
    const { from, to, all } = await this.historyRows(ownerId, query);
    return buildPositionReport({
      from,
      to,
      rows: all,
      filters: {
        mode: query.mode, underlying: query.underlying, strategyId: query.strategyId, result: query.result,
        strategyName: query.strategyId ? findStrategy(query.strategyId)?.name ?? query.strategyId : undefined,
      },
    });
  }

  private orderText(trade: Pick<Trade, 'mode' | 'status' | 'liveStep' | 'orders' | 'brokerId'>) {
    return trade.mode === 'LIVE' ? orderText(trade, this.brokers.get(trade.brokerId).name) : undefined;
  }

  private strategyOptions(ids: string[]) {
    return ids.map((id) => ({ id, name: findStrategy(id)?.name ?? id })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Every closed trade matching the filters, newest first, with its IST day. */
  private async historyRows(ownerId: string, query: PositionHistoryDto) {
    const today = istClock(Date.now() / 1000).day;
    const oldest = shiftDay(today, -HISTORY_DAYS);
    const from = query.from < oldest ? oldest : query.from;
    const to = query.to > today ? today : query.to;
    if (from > to) throw new BadRequestException('The start date is after the end date.');
    const filter: Record<string, unknown> = {
      ownerId, status: 'CLOSED', tradingDay: { $gte: from, $lte: to }, entryPrice: { $gt: 0 }, quantity: { $gt: 0 },
    };
    if (query.mode && query.mode !== 'ALL') filter.mode = query.mode;
    if (query.underlying) filter.underlying = query.underlying;
    if (query.strategyId) filter.strategyId = query.strategyId;
    if (query.result === 'PROFIT') filter.pnl = { $gt: 0 };
    if (query.result === 'LOSS') filter.pnl = { $lt: 0 };
    const [rows, strategyIds] = await Promise.all([
      this.trades.find(filter).sort({ exitAt: -1 }).lean().exec(),
      this.trades.distinct('strategyId', { ownerId, status: 'CLOSED' }).exec() as Promise<string[]>,
    ]);
    const all: HistoryRow[] = rows.map((trade) => ({ ...closedView(trade), tradingDay: trade.tradingDay }));
    return { from, to, oldest, all, strategyIds };
  }

  /** The alert engine's estimated entry premium for the same setup (any alert row of that strategy, index and candle). */
  private async setupPremiums(waiting: Trade[]): Promise<Map<string, number>> {
    const found = new Map<string, number>();
    if (!waiting.length) return found;
    const rows = await this.signals.find({
      status: 'WAITING',
      setupPremiumEntry: { $gt: 0 },
      $or: waiting.map(({ strategyId, underlying, timeframe, barTime }) => ({ strategyId, underlying, timeframe, barTime })),
    }, { strategyId: 1, underlying: 1, timeframe: 1, barTime: 1, setupPremiumEntry: 1 }).lean().exec();
    for (const row of rows) found.set(setupKey(row), row.setupPremiumEntry!);
    return found;
  }

  /** Only an estimate needs it, so a missing instrument file gives no capital instead of an error. */
  private lotSize(underlying: Underlying, spot: number, day: string): Promise<number | undefined> {
    const key = `${underlying}:${day}`;
    let size = this.lotSizes.get(key);
    if (!size) {
      size = (async () => {
        try {
          const [first] = this.brokers.list();
          return first ? (await this.brokers.get(first.id).atmOption(underlying, spot, 'CE', day)).lotSize : undefined;
        } catch (error) {
          this.logger.warn(`No lot size for ${underlying}: ${String(error)}`);
          this.lotSizes.delete(key);
          return undefined;
        }
      })();
      this.lotSizes.set(key, size);
    }
    return size;
  }

  /**
   * Closes every open trade now in profit (or in loss), from the engine's last option price. Like the close button:
   * a request flag, and the engine sells at the next price. A trade at exactly 0 or already closing is left alone.
   */
  async closePositions(ownerId: string, which: 'PROFIT' | 'LOSS', mode: 'ALL' | 'PAPER' | 'LIVE' = 'ALL') {
    const open = await this.trades
      .find({ ownerId, status: 'OPEN', exitRequested: { $ne: true }, ...(mode === 'ALL' ? {} : { mode }) })
      .lean().exec();
    const ids = open.filter((trade) => positionSide(trade) === which).map((trade) => trade._id);
    if (!ids.length) return { ok: true, closing: 0 };
    const { modifiedCount } = await this.trades
      .updateMany({ _id: { $in: ids }, ownerId, status: 'OPEN' }, { $set: { exitRequested: true } })
      .exec();
    return { ok: true, closing: modifiedCount };
  }

  /** Kill switch: no new setups, waiting ones cancelled, open ones sold at the next price. */
  async stopAll(ownerId: string) {
    await this.deployments.updateMany({ ownerId }, { $set: { enabled: false } }).exec();
    await this.cancelWaiting({ ownerId });
    const { matchedCount } = await this.trades
      .updateMany({ ownerId, status: 'OPEN' }, { $set: { exitRequested: true } })
      .exec();
    return { ok: true, closing: matchedCount };
  }

  /** Checks before a strategy trades live. */
  private async assertLive(ownerId: string, lots: number, unconfirmed: boolean) {
    if (unconfirmed) throw new BadRequestException('Confirm that this strategy will place real orders with your broker.');
    if (!(await this.access.liveAllowed(ownerId))) throw new BadRequestException('Live trading is not open for this account.');
    const account = await this.accounts.view(ownerId);
    if (!account) throw new BadRequestException('Connect a broker account first.');
    const broker = this.brokers.get(account.brokerId);
    if (!canTradeLive(broker)) throw new BadRequestException(`${broker.name} cannot place live orders here.`);
    if (lots > account.liveMaxLots) {
      throw new BadRequestException(`${lots} lots is above your live limit of ${account.liveMaxLots} lots. Raise the limit or use fewer lots.`);
    }
  }

  /**
   * Setups not bought yet are cancelled. A live buy order already working is left to finish: when it fills, the
   * option is sold again at once (exitRequested), because cancelling the record alone would leave the order at the broker.
   */
  private async cancelWaiting(filter: { ownerId: string; deploymentId?: string }) {
    await this.trades
      .updateMany({ ...filter, status: 'WAITING', liveStep: { $exists: false } }, { $set: { status: 'CANCELLED', exitReason: 'STOPPED' } })
      .exec();
    await this.trades.updateMany({ ...filter, status: 'WAITING', liveStep: 'ENTERING' }, { $set: { exitRequested: true } }).exec();
  }

  private async findDeployment(ownerId: string, id: string) {
    const row = isValidObjectId(id) ? await this.deployments.findOne({ _id: id, ownerId }).exec() : null;
    if (!row) throw new NotFoundException('Strategy not found.');
    return row;
  }
}
