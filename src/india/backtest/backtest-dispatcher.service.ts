import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { INDIA_CONNECTION } from '../india-database.module';
import { IndiaFusionBacktest } from '../fusion/fusion.schema';
import { Backtest, ended } from './backtest.schema';

/** 'fusion': an India Fusion AI backtest. */
type Kind = 'strategy' | 'fusion';

const CHECK_MS = 3_000;
const STALE_MS = 60_000;
const MAX_ATTEMPTS = 2;
/** Backtests running at the same time, for all users together. */
const MAX_RUNNING = 2;

/**
 * Starts each queued backtest (strategy or India Fusion AI) as a process of its own, so a long calculation never delays
 * live trades. Called by the India worker that holds the engine lease.
 */
@Injectable()
export class BacktestDispatcher {
  private readonly logger = new Logger(BacktestDispatcher.name);
  private nextCheck = 0;
  private busy = false;

  constructor(
    @InjectModel(Backtest.name, INDIA_CONNECTION) private readonly backtests: Model<Backtest>,
    @InjectModel(IndiaFusionBacktest.name, INDIA_CONNECTION) private readonly fusion: Model<IndiaFusionBacktest>,
  ) {}

  /** Both kinds share the queue: the model of each. */
  private models(): Array<[Kind, Model<Backtest> | Model<IndiaFusionBacktest>]> {
    return [['strategy', this.backtests], ['fusion', this.fusion]];
  }

  private async running(): Promise<number> {
    const counts = await Promise.all(this.models().map(([, model]) => (model as Model<Backtest>).countDocuments({ status: 'RUNNING' })));
    return counts.reduce((sum, count) => sum + count, 0);
  }

  /** The oldest queued backtest of either kind, marked RUNNING. */
  private async claim(): Promise<{ kind: Kind; id: string } | null> {
    const queued = await Promise.all(this.models().map(async ([kind, model]) => {
      const row = await (model as Model<Backtest>).findOne({ status: 'QUEUED' }).sort({ createdAt: 1 }).select('createdAt').lean().exec();
      return row ? { kind, model, createdAt: (row as { createdAt?: Date }).createdAt?.getTime() ?? 0 } : null;
    }));
    for (const next of queued.filter((row) => row !== null).sort((a, b) => a.createdAt - b.createdAt)) {
      const job = await (next.model as Model<Backtest>).findOneAndUpdate(
        { status: 'QUEUED' },
        { $set: { status: 'RUNNING', progress: 0, heartbeatAt: new Date() }, $inc: { attempts: 1 } },
        { sort: { createdAt: 1 } },
      ).lean().exec();
      if (job) return { kind: next.kind, id: String(job._id) };
    }
    return null;
  }

  async tick(): Promise<void> {
    if (this.busy || Date.now() < this.nextCheck) return;
    this.busy = true;
    this.nextCheck = Date.now() + CHECK_MS;
    try {
      await this.recover();
      while ((await this.running()) < MAX_RUNNING) {
        const job = await this.claim();
        if (!job) break;
        this.start(job.id, job.kind);
      }
    } finally {
      this.busy = false;
    }
  }

  /** A backtest whose process died (restart, crash) runs once more, then counts as failed. */
  private async recover() {
    const stale = { status: 'RUNNING' as const, heartbeatAt: { $lt: new Date(Date.now() - STALE_MS) } };
    for (const [, model] of this.models()) {
      const rows = model as Model<Backtest>;
      await rows.updateMany({ ...stale, attempts: { $lt: MAX_ATTEMPTS } }, { $set: { status: 'QUEUED' } }).exec();
      await rows.updateMany(stale, ended('FAILED', { error: 'The backtest stopped unexpectedly. Run it again.' })).exec();
    }
  }

  private start(id: string, kind: Kind) {
    const file = path.join(__dirname, '..', '..', 'india-backtest.js');
    const child = spawn(process.execPath, [file, id, kind], { stdio: 'inherit', windowsHide: true });
    const failed = (reason: string) => {
      this.logger.error(`Backtest ${id} process: ${reason}`);
      void ((kind === 'fusion' ? this.fusion : this.backtests) as Model<Backtest>).updateOne(
        { _id: id, status: 'RUNNING' }, ended('FAILED', { error: 'The backtest could not be completed. Run it again.' }),
      ).exec().catch(() => undefined);
    };
    child.on('error', (error) => failed(error.message));
    child.on('exit', (code) => {
      if (code) failed(`exit code ${code}`);
    });
  }
}
