import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { INDIA_CONNECTION } from '../india-database.module';
import { Backtest, ended } from './backtest.schema';

const CHECK_MS = 3_000;
const STALE_MS = 60_000;
const MAX_ATTEMPTS = 2;
/** Backtests running at the same time, for all users together. */
const MAX_RUNNING = 2;

/**
 * Starts each queued backtest as a process of its own, so a long calculation never delays live trades.
 * Called by the India worker that holds the engine lease.
 */
@Injectable()
export class BacktestDispatcher {
  private readonly logger = new Logger(BacktestDispatcher.name);
  private nextCheck = 0;
  private busy = false;

  constructor(@InjectModel(Backtest.name, INDIA_CONNECTION) private readonly backtests: Model<Backtest>) {}

  async tick(): Promise<void> {
    if (this.busy || Date.now() < this.nextCheck) return;
    this.busy = true;
    this.nextCheck = Date.now() + CHECK_MS;
    try {
      await this.recover();
      while ((await this.backtests.countDocuments({ status: 'RUNNING' })) < MAX_RUNNING) {
        const job = await this.backtests.findOneAndUpdate(
          { status: 'QUEUED' },
          { $set: { status: 'RUNNING', progress: 0, heartbeatAt: new Date() }, $inc: { attempts: 1 } },
          { sort: { createdAt: 1 } },
        ).lean().exec();
        if (!job) break;
        this.start(String(job._id));
      }
    } finally {
      this.busy = false;
    }
  }

  /** A backtest whose process died (restart, crash) runs once more, then counts as failed. */
  private async recover() {
    const stale = { status: 'RUNNING' as const, heartbeatAt: { $lt: new Date(Date.now() - STALE_MS) } };
    await this.backtests.updateMany({ ...stale, attempts: { $lt: MAX_ATTEMPTS } }, { $set: { status: 'QUEUED' } }).exec();
    await this.backtests.updateMany(stale, ended('FAILED', { error: 'The backtest stopped unexpectedly. Run it again.' })).exec();
  }

  private start(id: string) {
    const file = path.join(__dirname, '..', '..', 'india-backtest.js');
    const child = spawn(process.execPath, [file, id], { stdio: 'inherit', windowsHide: true });
    const failed = (reason: string) => {
      this.logger.error(`Backtest ${id} process: ${reason}`);
      void this.backtests.updateOne(
        { _id: id, status: 'RUNNING' }, ended('FAILED', { error: 'The backtest could not be completed. Run it again.' }),
      ).exec().catch(() => undefined);
    };
    child.on('error', (error) => failed(error.message));
    child.on('exit', (code) => {
      if (code) failed(`exit code ${code}`);
    });
  }
}
