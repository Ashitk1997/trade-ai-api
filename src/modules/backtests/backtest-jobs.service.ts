import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { isValidObjectId, Model, Types } from 'mongoose';
import { parseEnvBool } from '../../config/parse-env-bool';
import { BacktestReportDto } from '../../strategies/dto/strategy.dto';
import { StrategiesService } from '../../strategies/strategies.service';
import { paged } from '../platform/pagination.dto';
import { processHasRole } from '../platform/process-roles';
import { BacktestJob, BacktestJobDocument } from './backtest-job.schema';
import {
  MAX_ACTIVE_JOBS_PER_CUSTOMER,
  positiveInt,
  STALE_RUNNING_MS,
  staleJobAction,
  storableResult,
  withTimeout,
} from './backtest-job.util';

const POLL_MS = 5_000;
const HEARTBEAT_MS = 30_000;

/**
 * Asynchronous backtests (BACKTEST_JOBS_ENABLED). Jobs are queued in MongoDB and run by processes with the
 * backtest-worker role, one job at a time per process by default. Claiming is atomic, so two workers never
 * run the same job. Uses the existing strategy backtest engine unchanged; it reads price history only and
 * never places orders.
 */
@Injectable()
export class BacktestJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BacktestJobsService.name);
  private readonly workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  private timer?: NodeJS.Timeout;
  private running = 0;

  constructor(
    @InjectModel(BacktestJob.name) private readonly jobs: Model<BacktestJob>,
    private readonly strategies: StrategiesService,
    private readonly config: ConfigService,
  ) {}

  enabled(): boolean {
    return parseEnvBool(this.config.get<string>('BACKTEST_JOBS_ENABLED'), false);
  }

  private concurrency(): number {
    return positiveInt(this.config.get<string>('BACKTEST_WORKER_CONCURRENCY'), 1, 4);
  }

  private timeoutMs(): number {
    return positiveInt(this.config.get<string>('BACKTEST_JOB_TIMEOUT_MS'), 10 * 60_000);
  }

  onModuleInit() {
    if (!this.enabled() || !processHasRole('backtest-worker')) return;
    this.timer = setInterval(() => void this.pump(), POLL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ── Customer API ─────────────────────────────────────────────────────────

  async submit(ownerId: string, input: BacktestReportDto) {
    if (!this.enabled()) {
      throw new ServiceUnavailableException('Background backtests are not enabled on this server. Use POST /strategies/backtest-report.');
    }
    if (input.fromDate > input.toDate) throw new BadRequestException('The date range is invalid.');
    const owner = new Types.ObjectId(ownerId);
    const active = await this.jobs.countDocuments({ ownerId: owner, status: { $in: ['queued', 'running'] } }).exec();
    if (active >= MAX_ACTIVE_JOBS_PER_CUSTOMER) {
      throw new ConflictException(`You already have ${active} backtests queued or running. Wait for one to finish.`);
    }
    const job = await this.jobs.create({
      ownerId: owner,
      input: JSON.parse(JSON.stringify(input)) as Record<string, unknown>,
      status: 'queued',
    });
    return this.toPublic(job, false);
  }

  async list(ownerId: string, page: number, limit: number, skip: number) {
    const filter = { ownerId: new Types.ObjectId(ownerId) };
    const [rows, total] = await Promise.all([
      this.jobs.find(filter).select('-result').sort({ createdAt: -1 }).skip(skip).limit(limit).exec(),
      this.jobs.countDocuments(filter).exec(),
    ]);
    return paged(rows.map((row) => this.toPublic(row, false)), total, page, limit);
  }

  async get(ownerId: string, id: string) {
    return this.toPublic(await this.owned(ownerId, id), true);
  }

  /** Only a queued job can be cancelled; a running backtest cannot be interrupted safely. */
  async cancel(ownerId: string, id: string) {
    const job = await this.owned(ownerId, id);
    const updated = await this.jobs
      .findOneAndUpdate(
        { _id: job._id, status: 'queued' },
        { $set: { status: 'cancelled', finishedAt: new Date() } },
        { returnDocument: 'after' },
      )
      .exec();
    if (!updated) throw new ConflictException(`This backtest is ${job.status} and can no longer be cancelled.`);
    return this.toPublic(updated, false);
  }

  // ── Worker ───────────────────────────────────────────────────────────────

  /** One worker tick: recover dead runs, then start jobs up to the concurrency limit. */
  async pump(): Promise<void> {
    try {
      await this.recoverStale();
      while (this.running < this.concurrency()) {
        const job = await this.claimNext();
        if (!job) return;
        this.running += 1;
        void this.run(job).finally(() => {
          this.running -= 1;
        });
      }
    } catch (error) {
      this.logger.warn(`Backtest worker tick failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Atomically take the oldest queued job. */
  async claimNext(): Promise<BacktestJobDocument | null> {
    const now = new Date();
    return this.jobs
      .findOneAndUpdate(
        { status: 'queued' },
        { $set: { status: 'running', workerId: this.workerId, startedAt: now, heartbeatAt: now }, $inc: { attempts: 1 } },
        { sort: { createdAt: 1 }, returnDocument: 'after' },
      )
      .exec();
  }

  async run(job: BacktestJobDocument): Promise<void> {
    const heartbeat = setInterval(() => {
      void this.jobs.updateOne({ _id: job._id, workerId: this.workerId, status: 'running' }, { $set: { heartbeatAt: new Date() } }).exec();
    }, HEARTBEAT_MS);
    heartbeat.unref();
    try {
      const report = (await withTimeout(
        this.strategies.backtestReport(String(job.ownerId), job.input as unknown as BacktestReportDto),
        this.timeoutMs(),
        `Backtest took longer than ${Math.max(1, Math.round(this.timeoutMs() / 1000))} seconds; narrow the date range.`,
      )) as unknown as Record<string, unknown> & { summary?: unknown };
      const stored = storableResult(report);
      const input = job.input as Record<string, unknown>;
      await this.jobs
        .updateOne(
          { _id: job._id, workerId: this.workerId, status: 'running' },
          {
            $set: {
              status: 'succeeded',
              finishedAt: new Date(),
              result: stored.result,
              summary: stored.summary,
              resultTruncated: stored.truncated,
              provenance: {
                symbol: input.symbol,
                strategyId: input.strategyId ?? input.presetId,
                timeframe: (report as { timeframe?: unknown }).timeframe ?? input.timeframe ?? null,
                fromDate: input.fromDate,
                toDate: input.toDate,
                accountId: input.accountId ?? null,
                historyProvider: (report as { historyProvider?: unknown }).historyProvider ?? null,
                spread: input.spread ?? 0,
                slippage: input.slippage ?? 0,
                resultBytes: stored.bytes,
              },
            },
          },
        )
        .exec();
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      await this.jobs
        .updateOne(
          { _id: job._id, workerId: this.workerId, status: 'running' },
          { $set: { status: 'failed', finishedAt: new Date(), error: message } },
        )
        .exec();
      this.logger.warn(`Backtest ${String(job._id)} failed: ${message}`);
    } finally {
      clearInterval(heartbeat);
    }
  }

  /** Running jobs whose worker stopped heartbeating (process died): run once more, then fail. */
  async recoverStale(now = new Date()): Promise<number> {
    const stale = await this.jobs
      .find({ status: 'running', heartbeatAt: { $lt: new Date(now.getTime() - STALE_RUNNING_MS) } })
      .limit(20)
      .exec();
    let changed = 0;
    for (const job of stale) {
      const action = staleJobAction(job.attempts);
      const result = await this.jobs
        .updateOne(
          { _id: job._id, status: 'running', heartbeatAt: job.heartbeatAt },
          action === 'requeue'
            ? { $set: { status: 'queued' }, $unset: { workerId: 1, heartbeatAt: 1 } }
            : { $set: { status: 'failed', finishedAt: now, error: 'The worker running this backtest stopped. Try again with a shorter range.' } },
        )
        .exec();
      changed += result.modifiedCount;
    }
    return changed;
  }

  private async owned(ownerId: string, id: string): Promise<BacktestJobDocument> {
    if (!isValidObjectId(id)) throw new NotFoundException('Backtest not found.');
    const job = await this.jobs.findOne({ _id: id, ownerId: new Types.ObjectId(ownerId) }).exec();
    if (!job) throw new NotFoundException('Backtest not found.');
    return job;
  }

  private toPublic(job: BacktestJobDocument, withResult: boolean) {
    return {
      id: String(job._id),
      status: job.status,
      input: job.input,
      attempts: job.attempts,
      createdAt: job.createdAt,
      startedAt: job.startedAt ?? null,
      finishedAt: job.finishedAt ?? null,
      error: job.error ?? null,
      summary: job.summary ?? null,
      resultTruncated: job.resultTruncated,
      provenance: job.provenance ?? null,
      ...(withResult ? { result: job.result ?? null } : {}),
    };
  }
}
