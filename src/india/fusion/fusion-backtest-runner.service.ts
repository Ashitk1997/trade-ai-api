import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { DEFAULT_LOT_SIZE } from '../alerts/alert-report';
import { UpstoxIndex } from '../backtest/upstox-index';
import { LOOKBACK_DAYS, Underlying } from '../broker/broker.types';
import { INDIA_CONNECTION } from '../india-database.module';
import type { Bar } from '../strategy/strategy.types';
import { fusionBacktestReport, FusionBacktestTrade, simulateFusion } from './fusion-backtest';
import { IndiaFusionBacktest, IndiaFusionBacktestDocument } from './fusion.schema';

/** Upstox sends at most one month of one-minute candles at once. */
const CHUNK_DAYS = 28;
const HEARTBEAT_MS = 10_000;
const TRIES = 4;

class CancelledError extends Error {}

const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Runs one India Fusion AI backtest. Only used by the backtest process (src/india-backtest.ts). It reads prices and never trades. */
@Injectable()
export class FusionBacktestRunner {
  private readonly logger = new Logger(FusionBacktestRunner.name);
  /** Wait before a failed request is tried again. */
  retryMs = 2_000;

  constructor(
    @InjectModel(IndiaFusionBacktest.name, INDIA_CONNECTION) private readonly backtests: Model<IndiaFusionBacktest>,
    private readonly upstox: UpstoxIndex,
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
      await this.backtests.updateOne(running, { $set: { ...result, progress: 100, status: 'DONE', active: false } }).exec();
    } catch (error) {
      if (error instanceof CancelledError) return;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Fusion backtest ${id}: ${message}`);
      await this.backtests.updateOne(running, { $set: { status: 'FAILED', active: false, error: message.slice(0, 500) } }).exec();
    } finally {
      clearInterval(heartbeat);
    }
  }

  private async calculate(job: IndiaFusionBacktestDocument) {
    if (!this.upstox.configured()) throw new Error('Market data is not set up on the server.');
    const underlyings = job.underlyings as Underlying[];
    const vix = await this.vix(job);
    const trades: FusionBacktestTrade[] = [];
    const lotSizes: Record<string, number> = {};
    for (const [position, underlying] of underlyings.entries()) {
      const progress = (part: number) => this.progress(job, (100 * (position + part)) / underlyings.length);
      const minutes = await this.minutes(job, underlying, progress);
      if (!minutes.some((bar) => new Date((bar.time + 19_800) * 1000).toISOString().slice(0, 10) >= job.from)) {
        throw new Error(`There are no ${underlying} candles for these dates.`);
      }
      let lotSize = DEFAULT_LOT_SIZE[underlying];
      try {
        lotSize = (await this.upstox.optionLotSize(underlying, Math.floor(Date.now() / 1000))) ?? lotSize;
      } catch { /* the usual lot size */ }
      lotSizes[underlying] = lotSize;
      trades.push(...simulateFusion({ underlying, minutes, from: job.from, to: job.to, alertUntil: job.alertUntil, lotSize, vixAt: vix, slTrail: job.slTrail }));
      await progress(1);
    }
    trades.sort((a, b) => a.entryAt - b.entryAt);
    return { lotSizes, trades, ...fusionBacktestReport(trades) };
  }

  /** India VIX for any minute: the last one known then. */
  private async vix(job: IndiaFusionBacktestDocument): Promise<(time: number) => number> {
    const bars: Bar[] = [];
    for (let start = shiftDay(job.from, -7); start <= job.to; start = shiftDay(start, CHUNK_DAYS)) {
      const end = shiftDay(start, CHUNK_DAYS - 1);
      bars.push(...await this.retry(() => this.upstox.vix(start, end < job.to ? end : job.to)));
    }
    if (!bars.length) throw new Error('There are no India VIX prices for these dates.');
    bars.sort((a, b) => a.time - b.time);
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

  /** One-minute index candles, with the days before the start that the live agent also looks back on. */
  private async minutes(job: IndiaFusionBacktestDocument, underlying: Underlying, progress: (part: number) => Promise<void>): Promise<Bar[]> {
    const from = shiftDay(job.from, -LOOKBACK_DAYS);
    const chunks = Math.ceil((Date.parse(`${job.to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (CHUNK_DAYS * 86_400_000)) + 1;
    const out: Bar[] = [];
    let done = 0;
    for (let start = from; start <= job.to; start = shiftDay(start, CHUNK_DAYS)) {
      const end = shiftDay(start, CHUNK_DAYS - 1);
      out.push(...await this.retry(() => this.upstox.minutes(underlying, start, end < job.to ? end : job.to)));
      done += 1;
      await progress(Math.min(0.9, (0.9 * done) / chunks));
    }
    return out.sort((a, b) => a.time - b.time);
  }

  private async retry<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        if (attempt >= TRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, this.retryMs * attempt));
      }
    }
  }

  /** Also how a cancel is noticed: the backtest is then no longer RUNNING. */
  private async progress(job: IndiaFusionBacktestDocument, value: number) {
    const { matchedCount } = await this.backtests.updateOne(
      { _id: job._id, status: 'RUNNING' },
      { $set: { progress: Math.min(99, Math.round(value)), heartbeatAt: new Date() } },
    ).exec();
    if (!matchedCount) throw new CancelledError();
  }
}
