import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { BrokerRegistry } from '../broker/broker.registry';
import { UNDERLYINGS } from '../broker/broker.types';
import { LeaseLockService } from '../../modules/platform/lease-lock.service';
import { INDIA_ENGINE_LEASE } from '../common/engine-lease';
import { IndiaAccessService } from '../common/india-access.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { lastClosedBarStart } from '../market/session';
import { settingsProblem, STRATEGIES } from '../strategy/strategy.registry';
import { TIMEFRAMES } from '../strategy/strategy.types';
import { AccountsService } from './accounts.service';
import { CreateDeploymentDto, UpdateDeploymentDto } from './dto';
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
    const [account, planAllowed, engineLeases, deployments, active, history, stats] = await Promise.all([
      this.accounts.view(ownerId),
      this.access.check(ownerId, 15_000),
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
    return {
      mode: 'PAPER',
      /** false = the plan has no India auto trade: nothing new can start, open trades are still managed. */
      planAllowed: planAllowed !== false,
      /** false = the India worker process is not running, so nothing is traded or closed. */
      engineRunning: engineLeases.some((lease) => lease.expiresAt.getTime() > Date.now()),
      options: {
        brokers: this.brokers.list(),
        strategies: STRATEGIES.map(({ id, name, side, timeframes, evenLots, defaultSlBuffer, expiryDayOnly }) => (
          { id, name, side, timeframes, evenLots, defaultSlBuffer, expiryDayOnly }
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
    if (input.enabled) await this.access.assertAllowed(ownerId);
    // Start from the next candle: one that closed before the user pressed start is not traded.
    if (input.enabled && !row.enabled) {
      row.lastBarTime = lastClosedBarStart(Date.now() / 1000, row.timeframe) ?? row.lastBarTime;
      row.lastError = '';
    }
    if (input.enabled !== undefined) row.enabled = input.enabled;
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

  /** Kill switch: no new setups, waiting ones cancelled, open ones sold at the next price. */
  async stopAll(ownerId: string) {
    await this.deployments.updateMany({ ownerId }, { $set: { enabled: false } }).exec();
    await this.cancelWaiting({ ownerId });
    const { matchedCount } = await this.trades
      .updateMany({ ownerId, status: 'OPEN' }, { $set: { exitRequested: true } })
      .exec();
    return { ok: true, closing: matchedCount };
  }

  private cancelWaiting(filter: { ownerId: string; deploymentId?: string }) {
    return this.trades
      .updateMany({ ...filter, status: 'WAITING' }, { $set: { status: 'CANCELLED', exitReason: 'STOPPED' } })
      .exec();
  }

  private async findDeployment(ownerId: string, id: string) {
    const row = isValidObjectId(id) ? await this.deployments.findOne({ _id: id, ownerId }).exec() : null;
    if (!row) throw new NotFoundException('Strategy not found.');
    return row;
  }
}
