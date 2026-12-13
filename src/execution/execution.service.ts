import { processHasRole } from '../modules/platform/process-roles';
import { ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { MetaRpcPositionInfo } from '../brokers/metarpc.types';
import { AccountExecutionQueue } from './account-execution-queue';
import { ExecutionJob, ExecutionJobDocument } from './execution-job.schema';
import { QueuePaperExecutionDto } from './dto/queue-paper-execution.dto';
import { evaluatePaperRisk, RiskBook } from '../risk/risk-engine';
import { PaperCheckPreparation, RiskValidationService } from '../risk/risk-validation.service';
import { isConfirmedExecutionState, reconcileBrokerAttempt } from './reconcile-order';

@Injectable()
export class ExecutionService implements OnModuleInit {
  private readonly logger = new Logger(ExecutionService.name);
  private readonly queue = new AccountExecutionQueue();

  constructor(
    @InjectModel(ExecutionJob.name) private readonly jobs: Model<ExecutionJob>,
    private readonly risk: RiskValidationService,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly connections: MetaRpcConnectionService,
  ) {}

  onModuleInit() {
    // Paper jobs only (no broker order), but resume them in one process when PROCESS_ROLES is split.
    if (!processHasRole('execution-worker')) return;
    void this.resumePending();
  }

  async list(ownerId: string, accountId?: string) {
    const query: Record<string, unknown> = { ownerId: new Types.ObjectId(ownerId) };
    if (accountId) {
      if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
      query.accountId = new Types.ObjectId(accountId);
    }
    const rows = await this.jobs.find(query).sort({ createdAt: -1 }).limit(100).exec();
    return rows.map((row) => this.toPublic(row));
  }

  async submit(ownerId: string, assignmentId: string, input: QueuePaperExecutionDto) {
    const byExecution = await this.jobs.findOne({
      ownerId: new Types.ObjectId(ownerId),
      executionId: input.executionId,
    }).exec();
    if (byExecution) return this.toPublic(byExecution);

    const prepared = await this.risk.preparePaperCheck(ownerId, assignmentId, input);
    const bySignal = await this.jobs.findOne({
      ownerId: new Types.ObjectId(ownerId),
      accountId: new Types.ObjectId(prepared.accountId),
      signalId: input.signalId,
    }).exec();
    if (bySignal) return this.toPublic(bySignal);
    const blocking = await this.jobs.findOne({
      ownerId: new Types.ObjectId(ownerId),
      accountId: new Types.ObjectId(prepared.accountId),
      state: { $in: ['pending', 'sent', 'acknowledged', 'unknown'] },
    }).exec();
    if (blocking) {
      throw new ConflictException('A previous order attempt is unconfirmed. Reconcile it before queueing another order.');
    }
    let job: ExecutionJobDocument;
    try {
      job = await this.jobs.create({
        ownerId: new Types.ObjectId(ownerId),
        accountId: new Types.ObjectId(prepared.accountId),
        assignmentId: new Types.ObjectId(assignmentId),
        strategyId: prepared.strategyId,
        strategyVersion: prepared.strategyVersion,
        signalId: input.signalId,
        executionId: input.executionId,
        magicNumber: prepared.magicNumber,
        symbol: input.symbol.trim().toUpperCase(),
        direction: input.direction,
        entryPrice: input.entryPrice,
        stopLoss: input.stopLoss,
        takeProfit: input.takeProfit,
        timeframe: input.timeframe,
        state: 'pending',
        riskValidation: { approved: false, reasons: ['Waiting for the account queue.'], orderSent: false },
        brokerOrderStatus: 'NOT_SENT',
        reconciliationStatus: 'PENDING',
      }) as ExecutionJobDocument;
    } catch (error) {
      if (!this.isDuplicateKey(error)) throw error;
      const winner = await this.jobs.findOne({
        ownerId: new Types.ObjectId(ownerId),
        $or: [
          { executionId: input.executionId },
          { accountId: new Types.ObjectId(prepared.accountId), signalId: input.signalId },
        ],
      }).exec();
      if (winner) return this.toPublic(winner);
      throw new ConflictException('This execution is already queued.');
    }

    await this.queue.enqueue(prepared.accountId, () => this.finish(String(job._id), ownerId, assignmentId, input));
    const saved = await this.jobs.findOne({ _id: job._id, ownerId: new Types.ObjectId(ownerId) }).exec();
    return this.toPublic(saved ?? job);
  }

  private async finish(
    jobId: string,
    ownerId: string,
    assignmentId: string,
    input: QueuePaperExecutionDto,
  ) {
    const job = await this.jobs.findOne({ _id: jobId, ownerId: new Types.ObjectId(ownerId) }).exec();
    if (!job || job.state !== 'pending') return;
    const prepared = await this.risk.preparePaperCheck(ownerId, assignmentId, input);
    const decision = this.decide(prepared, await this.paperBook(prepared.accountId, job.symbol, String(job._id)));
    job.riskValidation = {
      approved: decision.approved,
      reasons: [...decision.reasons],
      volume: decision.volume,
      riskAmount: decision.riskAmount,
      orderSent: false,
    };
    job.brokerOrderStatus = 'NOT_SENT';
    if (!decision.approved || decision.volume === undefined || !prepared.spec) {
      job.state = 'rejected';
      job.reconciliationStatus = 'NOT_REQUIRED';
      job.volume = undefined;
      job.fillPrice = undefined;
    } else {
      job.state = 'filled';
      job.reconciliationStatus = 'NOT_REQUIRED';
      job.volume = decision.volume;
      job.fillPrice = job.direction === 'BUY' ? prepared.spec.ask : prepared.spec.bid;
    }
    await job.save();
    this.logger.log(
      `execution_job accountId=${prepared.accountId} executionId=${job.executionId} state=${job.state} brokerOrderStatus=${job.brokerOrderStatus} orderSent=false`,
    );
  }

  private decide(prepared: PaperCheckPreparation, paper: { openPositions: number; tradesToday: number; symbolExposureLots: number }) {
    if (!prepared.spec) return prepared.decision;
    const book: RiskBook = {
      ...prepared.book,
      openPositions: prepared.book.openPositions + paper.openPositions,
      tradesToday: prepared.book.tradesToday + paper.tradesToday,
      symbolExposureLots: prepared.book.symbolExposureLots + paper.symbolExposureLots,
    };
    return evaluatePaperRisk({
      limits: prepared.limits,
      book,
      spec: prepared.spec,
      intent: prepared.intent,
    });
  }

  private async paperBook(accountId: string, symbol: string, exceptJobId: string) {
    const rows = await this.jobs.find({
      accountId: new Types.ObjectId(accountId),
      state: 'filled',
    }).exec();
    const today = new Date().toISOString().slice(0, 10);
    let openPositions = 0;
    let tradesToday = 0;
    let symbolExposureLots = 0;
    for (const row of rows) {
      if (String(row._id) === exceptJobId) continue;
      openPositions += 1;
      symbolExposureLots += row.symbol === symbol ? row.volume ?? 0 : 0;
      const opened = (row as { createdAt?: Date }).createdAt ?? row.get?.('createdAt');
      if (opened instanceof Date && opened.toISOString().slice(0, 10) === today) tradesToday += 1;
      else if (!opened) tradesToday += 1;
    }
    return { openPositions, tradesToday, symbolExposureLots };
  }

  private async resumePending() {
    const pending = await this.jobs.find({ state: 'pending' }).limit(100).exec();
    for (const job of pending) {
      const input: QueuePaperExecutionDto = {
        executionId: job.executionId,
        signalId: job.signalId,
        symbol: job.symbol,
        direction: job.direction,
        entryPrice: job.entryPrice,
        stopLoss: job.stopLoss,
        takeProfit: job.takeProfit,
        timeframe: job.timeframe,
      };
      void this.queue.enqueue(String(job.accountId), () => this.finish(
        String(job._id),
        String(job.ownerId),
        String(job.assignmentId),
        input,
      ));
    }
    if (pending.length > 0) {
      this.logger.log(`execution_resume pending=${pending.length} orderSent=false`);
    }
    const unresolved = await this.jobs.find({ state: { $in: ['sent', 'acknowledged', 'unknown'] } }).limit(100).exec();
    for (const job of unresolved) {
      void this.queue.enqueue(String(job.accountId), () => this.reconcile(String(job.ownerId), String(job._id)));
    }
  }

  async noteBrokerTimeout(ownerId: string, jobId: string) {
    const job = await this.requireJob(ownerId, jobId);
    if (isConfirmedExecutionState(job.state)) return this.toPublic(job);
    job.state = 'unknown';
    job.brokerOrderStatus = 'UNKNOWN';
    job.reconciliationStatus = 'PENDING';
    job.riskValidation = {
      ...job.riskValidation,
      approved: false,
      orderSent: false,
      reasons: [...(job.riskValidation.reasons ?? []), 'Broker result timed out. No retry until reconciliation.'],
    };
    await job.save();
    this.logger.log(`execution_timeout accountId=${String(job.accountId)} executionId=${job.executionId} state=unknown orderSent=false`);
    return this.toPublic(job);
  }

  async reconcile(ownerId: string, jobId: string) {
    const job = await this.requireJob(ownerId, jobId);
    if (isConfirmedExecutionState(job.state)) return this.toPublic(job);
    const account = await this.accounts.findOne({
      _id: job.accountId,
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!account || account.connectionStatus !== 'CONNECTED' || !account.terminalId || !(job.magicNumber > 0)) {
      return this.leaveUnknown(job, 'Broker reconciliation is waiting for a connected terminal and magic number.');
    }
    let openOrders: MetaRpcPositionInfo[];
    let history: MetaRpcPositionInfo[];
    try {
      [openOrders, history] = await Promise.all([
        this.connections.listPositions(account.platform, account.terminalId),
        this.connections.tradeHistory(account.platform, account.terminalId),
      ]);
    } catch (error) {
      this.logger.warn(
        `execution_reconcile accountId=${String(job.accountId)} executionId=${job.executionId} queryFailed=${error instanceof Error ? error.message : String(error)}`,
      );
      return this.leaveUnknown(job, 'Broker position and history queries did not finish. The order was not retried.');
    }
    const outcome = reconcileBrokerAttempt({
      attempt: {
        accountId: String(job.accountId),
        magicNumber: job.magicNumber,
        symbol: job.symbol,
        direction: job.direction,
        executionId: job.executionId,
      },
      openOrders: openOrders.map((row) => this.toTradeRecord(String(job.accountId), row)),
      history: history.map((row) => this.toTradeRecord(String(job.accountId), row)),
      queriesCompleted: true,
    });
    job.state = outcome.state;
    job.brokerOrderStatus = outcome.brokerOrderStatus;
    job.reconciliationStatus = outcome.reconciliationStatus;
    job.brokerTicket = outcome.ticket;
    job.riskValidation = {
      ...job.riskValidation,
      approved: outcome.state === 'reconciled',
      orderSent: false,
      reasons: outcome.state === 'reconciled'
        ? ['Broker history confirmed this attempt.']
        : ['Broker open orders and history do not contain this attempt.'],
    };
    await job.save();
    this.logger.log(
      `execution_reconcile accountId=${String(job.accountId)} executionId=${job.executionId} state=${job.state} orderSent=false`,
    );
    return this.toPublic(job);
  }

  private toPublic(job: ExecutionJobDocument) {
    return {
      id: job.id,
      accountId: String(job.accountId),
      strategyId: job.strategyId,
      strategyVersion: job.strategyVersion,
      signalId: job.signalId,
      executionId: job.executionId,
      magicNumber: job.magicNumber ?? 0,
      symbol: job.symbol,
      direction: job.direction,
      state: job.state,
      riskValidation: {
        approved: job.riskValidation.approved,
        reasons: [...(job.riskValidation.reasons ?? [])],
        volume: job.riskValidation.volume,
        riskAmount: job.riskValidation.riskAmount,
        orderSent: false as const,
      },
      brokerOrderStatus: job.brokerOrderStatus,
      reconciliationStatus: job.reconciliationStatus,
      volume: job.volume,
      fillPrice: job.fillPrice,
      brokerTicket: job.brokerTicket,
      orderSent: false as const,
      createdAt: job.get?.('createdAt'),
    };
  }

  private async leaveUnknown(job: ExecutionJobDocument, reason: string) {
    job.state = 'unknown';
    job.brokerOrderStatus = 'UNKNOWN';
    job.reconciliationStatus = 'PENDING';
    job.riskValidation = {
      ...job.riskValidation,
      approved: false,
      orderSent: false,
      reasons: [...new Set([...(job.riskValidation.reasons ?? []), reason])],
    };
    await job.save();
    return this.toPublic(job);
  }

  private async requireJob(ownerId: string, jobId: string) {
    if (!isValidObjectId(jobId)) throw new NotFoundException('Execution job not found.');
    const job = await this.jobs.findOne({ _id: jobId, ownerId: new Types.ObjectId(ownerId) }).exec();
    if (!job) throw new NotFoundException('Execution job not found.');
    return job;
  }

  private toTradeRecord(accountId: string, row: MetaRpcPositionInfo) {
    return {
      accountId,
      magicNumber: row.magicNumber,
      symbol: row.symbol,
      direction: row.side,
      ticket: row.ticket,
      comment: row.comment,
      executionId: row.comment?.includes('exec-') ? row.comment.match(/exec-[A-Za-z0-9_-]+/)?.[0] : undefined,
    };
  }

  private isDuplicateKey(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
  }
}
