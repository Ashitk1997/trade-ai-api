import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { BrokerRegistry } from '../broker/broker.registry';
import { canTradeLive, UNDERLYINGS } from '../broker/broker.types';
import { LeaseLockService } from '../../modules/platform/lease-lock.service';
import { INDIA_ENGINE_LEASE } from '../common/engine-lease';
import { IndiaAccessService } from '../common/india-access.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock, lastClosedBarStart } from '../market/session';
import { settingsProblem, STRATEGIES } from '../strategy/strategy.registry';
import { TIMEFRAMES } from '../strategy/strategy.types';
import { AccountsService } from './accounts.service';
import { CreateDeploymentDto, UpdateDeploymentDto } from './dto';
import { positionSide, positionView, waitingView } from './positions';
import { Deployment, Trade } from './schemas';

/** User actions. They change settings or set a request flag; only EngineService buys and sells. */
@Injectable()
export class TradingService {
  constructor(
    @InjectModel(Deployment.name, INDIA_CONNECTION) private readonly deployments: Model<Deployment>,
    @InjectModel(Trade.name, INDIA_CONNECTION) private readonly trades: Model<Trade>,
    private readonly accounts: AccountsService,
    private readonly brokers: BrokerRegistry,
    private readonly access: IndiaAccessService,
    private readonly leases: LeaseLockService,
  ) {}

  async overview(ownerId: string) {
    const [account, planAllowed, liveAllowed, liveToday, engineLeases, deployments, active, history, stats] = await Promise.all([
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
    ]);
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
        strategies: STRATEGIES.map(({ id, name, summary, side, timeframes, evenLots, defaultSlBuffer, expiryDayOnly }) => (
          { id, name, summary, side, timeframes, evenLots, defaultSlBuffer, expiryDayOnly }
        )),
        underlyings: UNDERLYINGS,
        timeframes: TIMEFRAMES,
      },
      account,
      deployments: deployments.map((row) => ({
        ...row,
        stats: stats.find((s) => s._id === String(row._id)) ?? { trades: 0, wins: 0, pnl: 0 },
      })),
      active,
      history,
      totals: stats.reduce(
        (sum, s) => ({ trades: sum.trades + s.trades, wins: sum.wins + s.wins, pnl: sum.pnl + s.pnl }),
        { trades: 0, wins: 0, pnl: 0 },
      ),
    };
  }

  async create(ownerId: string, input: CreateDeploymentDto) {
    const problem = settingsProblem(input.strategyId, input.timeframe, input.lots, input);
    if (problem) throw new BadRequestException(problem);
    try {
      return await this.deployments.create({ ...input, ownerId, enabled: false });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new ConflictException('This strategy is already added for this index and timeframe.');
      }
      throw error;
    }
  }

  async update(ownerId: string, id: string, input: UpdateDeploymentDto) {
    const row = await this.findDeployment(ownerId, id);
    const problem = input.lots === undefined ? null : settingsProblem(row.strategyId, row.timeframe, input.lots);
    if (problem) throw new BadRequestException(problem);
    const mode = input.mode ?? row.mode ?? 'PAPER';
    if (mode === 'LIVE') await this.assertLive(ownerId, input.lots ?? row.lots, row.mode !== 'LIVE' && !input.confirmLive);
    if (input.enabled) await this.access.assertAllowed(ownerId);
    // Start from the next candle: one that closed before the user pressed start is not traded.
    if (input.enabled && !row.enabled) {
      row.lastBarTime = lastClosedBarStart(Date.now() / 1000, row.timeframe) ?? row.lastBarTime;
      row.lastError = '';
    }
    if (input.enabled !== undefined) row.enabled = input.enabled;
    if (input.mode !== undefined) row.mode = input.mode;
    if (input.lots !== undefined) row.lots = input.lots;
    if (input.slBufferPoints !== undefined) row.slBufferPoints = input.slBufferPoints;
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

  /** Positions page: open trades with their profit or loss now, and setups not bought yet. */
  async positions(ownerId: string) {
    const rows = await this.trades.find({ ownerId, status: { $in: ['WAITING', 'OPEN'] } }).sort({ createdAt: -1 }).lean().exec();
    const open = rows.filter((trade) => trade.status === 'OPEN').map(positionView);
    const sum = (list: typeof open) => Math.round(list.reduce((total, row) => total + (row.pnl ?? 0), 0) * 100) / 100;
    return {
      open,
      waiting: rows.filter((trade) => trade.status === 'WAITING').map(waitingView),
      summary: {
        open: open.length,
        profitable: open.filter((row) => !row.closing && (row.pnl ?? 0) > 0).length,
        losing: open.filter((row) => !row.closing && (row.pnl ?? 0) < 0).length,
        pnl: sum(open),
        paperPnl: sum(open.filter((row) => row.mode === 'PAPER')),
        livePnl: sum(open.filter((row) => row.mode === 'LIVE')),
      },
    };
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
