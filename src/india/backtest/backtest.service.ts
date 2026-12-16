import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { BrokerRegistry } from '../broker/broker.registry';
import { IndiaAccessService } from '../common/india-access.service';
import { AccountsService } from '../engine/accounts.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock } from '../market/session';
import { settingsProblem } from '../strategy/strategy.registry';
import { CreateBacktestDto } from './backtest.dto';
import { Backtest, ended } from './backtest.schema';
import type { BacktestUnit } from './report';
import { UPSTOX_FIRST_DAY, UpstoxIndex } from './upstox-index';

const DAY_MS = 86_400_000;
/** Older results of a user are removed. */
const KEEP = 20;

/** User actions: queue, read, cancel and delete. The calculation runs in its own process. */
@Injectable()
export class BacktestService {
  constructor(
    @InjectModel(Backtest.name, INDIA_CONNECTION) private readonly backtests: Model<Backtest>,
    private readonly accounts: AccountsService,
    private readonly brokers: BrokerRegistry,
    private readonly access: IndiaAccessService,
    private readonly upstox: UpstoxIndex,
  ) {}

  /** What a new backtest would be measured in now, or null when there is no source of prices. */
  async unit(ownerId: string): Promise<BacktestUnit | null> {
    const account = await this.accounts.view(ownerId);
    if (account && account.tokenExpiresAt.getTime() > Date.now()) {
      const broker = this.brokers.get(account.brokerId);
      if (broker.optionHistory && (broker.indexHistory || this.upstox.configured())) return 'RUPEES';
    }
    return this.upstox.configured() ? 'POINTS' : null;
  }

  list(ownerId: string) {
    return this.backtests.find({ ownerId }).select('-trades -months').sort({ createdAt: -1 }).limit(KEEP).lean().exec();
  }

  async get(ownerId: string, id: string) {
    const row = isValidObjectId(id) ? await this.backtests.findOne({ _id: id, ownerId }).lean().exec() : null;
    if (!row) throw new NotFoundException('Backtest not found.');
    return row;
  }

  async create(ownerId: string, input: CreateBacktestDto) {
    this.checkDates(input.from, input.to);
    const problem = settingsProblem(input.strategyId, input.timeframe, input.lots);
    if (problem) throw new BadRequestException(problem);
    await this.access.assertAllowed(ownerId);
    const unit = await this.unit(ownerId);
    if (!unit) throw new BadRequestException('Connect your broker first. Backtest prices come from your own broker login.');
    if (this.upstox.configured() && input.from < UPSTOX_FIRST_DAY) {
      throw new BadRequestException('Prices are available from 1 January 2022.');
    }
    try {
      const { _id, status } = await this.backtests.create({ ...input, unit, ownerId });
      await this.dropOld(ownerId);
      return { _id, status };
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new ConflictException('A backtest is already running. Wait for it or cancel it.');
      }
      throw error;
    }
  }

  /** Cancels a backtest that is not finished, and removes one that is. */
  async remove(ownerId: string, id: string) {
    await this.get(ownerId, id);
    const { matchedCount } = await this.backtests.updateOne({ _id: id, ownerId, active: true }, ended('CANCELLED')).exec();
    if (!matchedCount) await this.backtests.deleteOne({ _id: id, ownerId }).exec();
    return { ok: true };
  }

  private checkDates(from: string, to: string) {
    const [start, end] = [from, to].map((day) => Date.parse(`${day}T00:00:00Z`));
    const today = Date.parse(`${istClock(Date.now() / 1000).day}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new BadRequestException('Enter valid dates.');
    if (start > end) throw new BadRequestException('The start date is after the end date.');
    if (end >= today) throw new BadRequestException('The end date must be before today.');
    if (end - start > 366 * DAY_MS) throw new BadRequestException('One backtest can cover at most 1 year.');
    if (today - start > 5 * 365 * DAY_MS) throw new BadRequestException('Prices are available for the last 5 years only.');
  }

  private async dropOld(ownerId: string) {
    const old = await this.backtests.find({ ownerId }).sort({ createdAt: -1 }).skip(KEEP).select('_id').lean().exec();
    if (old.length) await this.backtests.deleteMany({ _id: { $in: old.map((row) => row._id) } }).exec();
  }
}
