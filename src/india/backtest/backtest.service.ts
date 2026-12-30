import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { BrokerRegistry } from '../broker/broker.registry';
import { IndiaAccessService } from '../common/india-access.service';
import { AccountsService } from '../engine/accounts.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock } from '../market/session';
import { settingsProblem } from '../strategy/strategy.registry';
import { optionsOf } from '../strategy/strategy.types';
import { CreateBacktestDto } from './backtest.dto';
import { indiaBacktestModel } from './backtest-export';
import { backtestFile, type DownloadFile, type FileFormat } from './backtest-file';
import { Backtest, BacktestTrades, ended, itemsOf } from './backtest.schema';
import type { BacktestTrade, BacktestUnit } from './report';
import { UPSTOX_FIRST_DAY, UpstoxIndex } from './upstox-index';

const DAY_MS = 86_400_000;
/** Older results of a user are removed. */
const KEEP = 20;

/** User actions: queue, read, cancel and delete. The calculation runs in its own process. */
@Injectable()
export class BacktestService {
  constructor(
    @InjectModel(Backtest.name, INDIA_CONNECTION) private readonly backtests: Model<Backtest>,
    @InjectModel(BacktestTrades.name, INDIA_CONNECTION) private readonly tradeRows: Model<BacktestTrades>,
    private readonly accounts: AccountsService,
    private readonly brokers: BrokerRegistry,
    private readonly access: IndiaAccessService,
    private readonly upstox: UpstoxIndex,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  /** What a new backtest would be measured in now, or null when there is no source of prices. */
  async unit(ownerId: string): Promise<BacktestUnit | null> {
    const account = await this.accounts.view(ownerId);
    if (account?.optionHistory && account.tokenExpiresAt.getTime() > Date.now()) {
      const broker = this.brokers.get(account.brokerId);
      if (broker.optionHistory && (broker.indexHistory || this.upstox.configured())) return 'RUPEES';
    }
    return this.upstox.configured() ? 'POINTS' : null;
  }

  async list(ownerId: string) {
    const rows = await this.backtests.find({ ownerId }).select('-trades -months -items.months')
      .sort({ createdAt: -1 }).limit(KEEP).lean().exec();
    return rows.map((row) => ({ ...row, items: itemsOf(row) }));
  }

  async get(ownerId: string, id: string) {
    const row = isValidObjectId(id) ? await this.backtests.findOne({ _id: id, ownerId }).select('-trades').lean().exec() : null;
    if (!row) throw new NotFoundException('Backtest not found.');
    return { ...row, items: itemsOf(row) };
  }

  async trades(ownerId: string, id: string, item: number) {
    const { items } = await this.get(ownerId, id);
    if (!items[item]) throw new NotFoundException('Backtest not found.');
    const stored = await this.tradeRows.findOne({ backtestId: id, item }).lean().exec();
    // A backtest from before a run could have several items keeps its trades itself.
    const old = stored ? null : await this.backtests.findById(id).select('trades').lean().exec();
    return { trades: stored?.trades ?? old?.trades ?? [] };
  }

  /** A finished backtest, every item and trade, as a file. */
  async export(ownerId: string, id: string, format: FileFormat): Promise<DownloadFile> {
    const run = await this.get(ownerId, id);
    if (run.status !== 'DONE') throw new BadRequestException('The backtest is not finished yet.');
    const stored = await this.tradeRows.find({ backtestId: id }).lean().exec();
    const old = stored.length ? null : await this.backtests.findById(id).select('trades').lean().exec();
    const trades: BacktestTrade[][] = run.items.map((_, item) => stored.find((row) => row.item === item)?.trades ?? (item === 0 ? old?.trades ?? [] : []));
    return backtestFile(indiaBacktestModel(run, run.items, trades), format);
  }

  async create(ownerId: string, input: CreateBacktestDto) {
    this.checkDates(input.from, input.to);
    const stops = input.stopPoints ?? {};
    for (const [underlying, points] of Object.entries(stops)) {
      if (!input.underlyings.includes(underlying) || typeof points !== 'number' || !(points === 0 || (points >= 1 && points <= 5000))) {
        throw new BadRequestException('Enter each SL as 1 to 5000 index points, for a chosen index.');
      }
    }
    for (const strategy of input.strategies) {
      await this.rules?.assertStrategy(ownerId, 'INDIA', strategy.strategyId);
      const problem = settingsProblem(strategy.strategyId, strategy.timeframe, input.lots, strategy, true);
      if (problem) throw new BadRequestException(problem);
    }
    // Free for every user who may open the India page, also without the plan: it shows what the plan would do.
    const unit = await this.unit(ownerId);
    if (!unit) throw new BadRequestException('Connect your broker first. Backtest prices come from your own broker login.');
    if (this.upstox.configured() && input.from < UPSTOX_FIRST_DAY) {
      throw new BadRequestException('Prices are available from 1 January 2022.');
    }
    const { strategies, underlyings, lots, from, to } = input;
    const items = strategies.flatMap(({ strategyId, timeframe, slBufferPoints, trailStartR, trailDistanceR, trailRemoveTarget, ...options }) =>
      underlyings.map((underlying) => ({
        strategyId, underlying, timeframe, slBufferPoints, ...optionsOf(options), ...(stops[underlying] ? { stopPoints: stops[underlying] } : {}),
        ...(trailDistanceR === undefined ? {} : { trailStartR, trailDistanceR, trailRemoveTarget: Boolean(trailRemoveTarget) }),
      })));
    try {
      const { _id, status } = await this.backtests.create({ items, lots, from, to, unit, ownerId });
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
    if (!matchedCount) await this.drop([id]);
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
    if (old.length) await this.drop(old.map((row) => String(row._id)));
  }

  private async drop(ids: string[]) {
    await this.tradeRows.deleteMany({ backtestId: { $in: ids } }).exec();
    await this.backtests.deleteMany({ _id: { $in: ids } }).exec();
  }
}
