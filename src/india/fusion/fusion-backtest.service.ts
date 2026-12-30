import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { backtestFile, type DownloadFile, type FileFormat } from '../backtest/backtest-file';
import { UPSTOX_FIRST_DAY, UpstoxIndex } from '../backtest/upstox-index';
import { INDIA_CONNECTION } from '../india-database.module';
import { istClock } from '../market/session';
import { fusionBacktestModel } from './fusion-backtest-export';
import type { FusionBacktestTrade } from './fusion-backtest';
import { CreateFusionBacktestDto } from './fusion.dto';
import { DEFAULT_ALERT_UNTIL, IndiaFusionBacktest } from './fusion.schema';

const DAY_MS = 86_400_000;
/** Older results of an owner are removed. */
const KEEP = 10;

/** Queue, read, cancel, delete and download India Fusion AI backtests. The calculation runs in the backtest process. */
@Injectable()
export class FusionBacktestService {
  constructor(
    @InjectModel(IndiaFusionBacktest.name, INDIA_CONNECTION) private readonly backtests: Model<IndiaFusionBacktest>,
    private readonly upstox: UpstoxIndex,
  ) {}

  list(ownerId: string) {
    return this.backtests.find({ ownerId }).select('-trades -byHour').sort({ createdAt: -1 }).limit(KEEP).lean().exec();
  }

  async get(ownerId: string, id: string) {
    const row = isValidObjectId(id) ? await this.backtests.findOne({ _id: id, ownerId }).lean().exec() : null;
    if (!row) throw new NotFoundException('Backtest not found.');
    return row;
  }

  async create(ownerId: string, input: CreateFusionBacktestDto) {
    if (!this.upstox.configured()) throw new BadRequestException('Market data is not set up on the server.');
    this.checkDates(input.from, input.to);
    try {
      const { _id, status } = await this.backtests.create({
        ownerId, from: input.from, to: input.to, underlyings: input.underlyings, alertUntil: input.alertUntil ?? DEFAULT_ALERT_UNTIL,
        ...(input.slTrail ? { slTrail: true } : {}),
      });
      const old = await this.backtests.find({ ownerId }).sort({ createdAt: -1 }).skip(KEEP).select('_id').lean().exec();
      if (old.length) await this.backtests.deleteMany({ _id: { $in: old.map((row) => row._id) } }).exec();
      return { _id, status };
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new ConflictException('A backtest is already running. Wait for it or cancel it.');
      throw error;
    }
  }

  /** Cancels a backtest that is not finished, and removes one that is. */
  async remove(ownerId: string, id: string) {
    await this.get(ownerId, id);
    const { matchedCount } = await this.backtests.updateOne({ _id: id, ownerId, active: true }, { $set: { status: 'CANCELLED', active: false } }).exec();
    if (!matchedCount) await this.backtests.deleteOne({ _id: id, ownerId }).exec();
    return { ok: true };
  }

  async export(ownerId: string, id: string, format: FileFormat): Promise<DownloadFile> {
    const run = await this.get(ownerId, id);
    if (run.status !== 'DONE') throw new BadRequestException('The backtest is not finished yet.');
    return backtestFile(fusionBacktestModel(run, (run.trades ?? []) as FusionBacktestTrade[]), format);
  }

  private checkDates(from: string, to: string) {
    const [start, end] = [from, to].map((day) => Date.parse(`${day}T00:00:00Z`));
    const today = Date.parse(`${istClock(Date.now() / 1000).day}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new BadRequestException('Enter valid dates.');
    if (start > end) throw new BadRequestException('The start date is after the end date.');
    if (end >= today) throw new BadRequestException('The end date must be before today.');
    if (end - start > 366 * DAY_MS) throw new BadRequestException('One backtest can cover at most 1 year.');
    if (from < UPSTOX_FIRST_DAY) throw new BadRequestException('Prices are available from 1 January 2022.');
  }
}
