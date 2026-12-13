import { ConflictException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { AdminAudit } from '../../admin/admin-audit.schema';
import { PushNotificationService } from '../../notifications/push-notification.service';
import { User } from '../../users/user.schema';
import { Lease, LeaseLockService } from '../platform/lease-lock.service';
import { paged } from '../platform/pagination.dto';
import { ProcessRolesService } from '../platform/platform.module';
import { TerminalSession } from '../terminals/schemas/terminal-session.schema';
import { TerminalUsageSegment } from '../terminals/schemas/terminal-usage-segment.schema';
import { MS_PER_HOUR, parseMonthKey, sumUsageMs, utcMonthWindow } from '../terminals/terminal-usage.util';
import {
  BillingLedgerEntry,
  COMPANY_WALLET_KEY,
  CompanyWallet,
  CompanyWalletDocument,
  LedgerEntryType,
  MrpcRecharge,
  UsageReconciliation,
} from './company-billing.schemas';
import { estimateCompanyBalance, reconcileMonth, round2 } from './company-billing.util';
import {
  CreateReconciliationDto,
  RecordAdjustmentDto,
  RecordProviderBalanceDto,
  RecordRechargeDto,
  UpdateCompanyWalletDto,
} from './company-billing.dto';

const ALERT_INTERVAL_MS = 60 * 60_000;
const ALERT_REPEAT_MS = 12 * 60 * 60_000;
const ALERT_LEASE_KEY = 'company-billing:alerts';

@Injectable()
export class CompanyBillingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CompanyBillingService.name);
  private timer?: NodeJS.Timeout;
  private lease?: Lease;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(CompanyWallet.name) private readonly wallets: Model<CompanyWallet>,
    @InjectModel(MrpcRecharge.name) private readonly recharges: Model<MrpcRecharge>,
    @InjectModel(BillingLedgerEntry.name) private readonly ledger: Model<BillingLedgerEntry>,
    @InjectModel(UsageReconciliation.name) private readonly reconciliations: Model<UsageReconciliation>,
    @InjectModel(TerminalUsageSegment.name) private readonly segments: Model<TerminalUsageSegment>,
    @InjectModel(TerminalSession.name) private readonly sessions: Model<TerminalSession>,
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(AdminAudit.name) private readonly audit: Model<AdminAudit>,
    private readonly push: PushNotificationService,
    private readonly roles: ProcessRolesService,
    private readonly locks: LeaseLockService,
  ) {}

  onModuleInit() {
    if (!this.roles.has('billing-worker')) return;
    this.timer = setInterval(() => void this.checkLowBalance(), ALERT_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ── Wallet ───────────────────────────────────────────────────────────────

  async getWallet() {
    const wallet = await this.ensureWallet();
    const since = wallet.providerBalanceAsOf;
    const [rechargeSum] = await this.recharges.aggregate<{ total: number }>([
      { $match: since ? { paidAt: { $gt: since } } : {} },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]).exec();
    const usageFrom = since ?? (await this.firstSegmentStart()) ?? new Date();
    const usageMs = await this.usageMsBetween(usageFrom, new Date());
    const estimate = estimateCompanyBalance({
      providerBalance: wallet.providerReportedBalance ?? undefined,
      providerBalanceAsOf: since,
      rechargesSinceSnapshot: round2(rechargeSum?.total ?? 0),
      usageHoursSinceSnapshot: usageMs / MS_PER_HOUR,
      ratePerTerminalHour: wallet.ratePerTerminalHour,
      lowBalanceThreshold: wallet.lowBalanceThreshold,
    });
    return {
      currency: wallet.currency,
      providerReportedBalance: wallet.providerReportedBalance ?? null,
      providerBalanceAsOf: wallet.providerBalanceAsOf ?? null,
      ratePerTerminalHour: wallet.ratePerTerminalHour,
      lowBalanceThreshold: wallet.lowBalanceThreshold,
      reconciliationTolerance: wallet.reconciliationTolerance,
      autoRechargeAuthorized: wallet.autoRechargeAuthorized,
      autoRechargeAvailable: false,
      estimate: {
        ...estimate,
        usageHoursSinceSnapshot: round2(usageMs / MS_PER_HOUR),
        note: 'Internal estimate from connected terminal-hours × configured rate. The MRPC provider balance is authoritative.',
      },
    };
  }

  async updateWallet(actorId: string, input: UpdateCompanyWalletDto) {
    const patch: Record<string, unknown> = {};
    if (input.currency) patch.currency = input.currency.toUpperCase();
    if (input.ratePerTerminalHour !== undefined) patch.ratePerTerminalHour = input.ratePerTerminalHour;
    if (input.lowBalanceThreshold !== undefined) patch.lowBalanceThreshold = round2(input.lowBalanceThreshold);
    if (input.reconciliationTolerance !== undefined) patch.reconciliationTolerance = input.reconciliationTolerance;
    if (input.autoRechargeAuthorized !== undefined) patch.autoRechargeAuthorized = input.autoRechargeAuthorized;
    await this.ensureWallet();
    await this.wallets.updateOne({ key: COMPANY_WALLET_KEY }, { $set: patch }).exec();
    await this.recordAudit(actorId, 'company_wallet.update', patch);
    return this.getWallet();
  }

  async recordProviderBalance(actorId: string, input: RecordProviderBalanceDto) {
    const asOf = input.asOf ?? new Date();
    if (asOf.getTime() > Date.now() + 60_000) throw new ConflictException('asOf cannot be in the future.');
    await this.ensureWallet();
    await this.wallets.updateOne(
      { key: COMPANY_WALLET_KEY },
      { $set: { providerReportedBalance: round2(input.balance), providerBalanceAsOf: asOf } },
    ).exec();
    await this.recordAudit(actorId, 'company_wallet.provider_balance', { balance: round2(input.balance), asOf });
    return this.getWallet();
  }

  // ── Recharges / ledger ───────────────────────────────────────────────────

  /** Records a recharge already paid at the provider. This never moves money. */
  async recordRecharge(actorId: string, input: RecordRechargeDto) {
    const wallet = await this.ensureWallet();
    const currency = (input.currency ?? wallet.currency).toUpperCase();
    const amount = round2(input.amount);
    const actor = new Types.ObjectId(actorId);
    try {
      const recharge = await this.withOptionalTransaction(async (session) => {
        const [created] = await this.recharges.create([{
          amount,
          currency,
          paidAt: input.paidAt,
          reference: input.reference?.trim() || undefined,
          method: input.method?.trim() || undefined,
          note: input.note?.trim() || undefined,
          recordedBy: actor,
        }], { session });
        await this.ledger.create([{
          type: 'recharge',
          amount,
          currency,
          refId: created._id,
          note: input.note?.trim() || `MRPC recharge${input.reference ? ` ${input.reference}` : ''}`,
          createdBy: actor,
        }], { session });
        return created;
      });
      await this.recordAudit(actorId, 'company_wallet.recharge', { amount, currency, reference: input.reference });
      return { id: String(recharge._id), amount, currency, paidAt: recharge.paidAt, reference: recharge.reference ?? null };
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) {
        throw new ConflictException('A recharge with this reference is already recorded.');
      }
      throw error;
    }
  }

  async listRecharges(page: number, limit: number, skip: number) {
    const [rows, total] = await Promise.all([
      this.recharges.find().sort({ paidAt: -1 }).skip(skip).limit(limit).lean().exec(),
      this.recharges.countDocuments().exec(),
    ]);
    return paged(rows.map((row) => ({
      id: String(row._id),
      amount: row.amount,
      currency: row.currency,
      paidAt: row.paidAt,
      reference: row.reference ?? null,
      method: row.method ?? null,
      note: row.note ?? null,
      recordedBy: String(row.recordedBy),
    })), total, page, limit);
  }

  async recordAdjustment(actorId: string, input: RecordAdjustmentDto) {
    const wallet = await this.ensureWallet();
    const amount = round2(input.amount);
    if (amount === 0) throw new ConflictException('Adjustment amount cannot be zero.');
    const [entry] = await this.ledger.create([{
      type: 'adjustment',
      amount,
      currency: wallet.currency,
      note: input.note.trim(),
      createdBy: new Types.ObjectId(actorId),
    }]);
    await this.recordAudit(actorId, 'company_wallet.adjustment', { amount, note: input.note });
    return { id: String(entry._id), amount, currency: wallet.currency };
  }

  async listLedger(type: LedgerEntryType | undefined, page: number, limit: number, skip: number) {
    const filter: { type?: LedgerEntryType } = type ? { type } : {};
    const [rows, total, totals] = await Promise.all([
      this.ledger.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean().exec(),
      this.ledger.countDocuments(filter).exec(),
      this.ledger.aggregate<{ _id: string; total: number }>([
        { $group: { _id: '$type', total: { $sum: '$amount' } } },
      ]).exec(),
    ]);
    const byType = Object.fromEntries(totals.map((row) => [row._id, round2(row.total)]));
    return {
      ...paged(rows.map((row) => ({
        id: String(row._id),
        type: row.type,
        amount: row.amount,
        currency: row.currency,
        month: row.month ?? null,
        note: row.note ?? null,
        createdBy: String(row.createdBy),
        createdAt: (row as { createdAt?: Date }).createdAt ?? null,
      })), total, page, limit),
      totals: { ...byType, net: round2(totals.reduce((sum, row) => sum + row.total, 0)) },
    };
  }

  // ── Usage ────────────────────────────────────────────────────────────────

  async usage(monthKey: string | undefined, groupBy: 'terminal' | 'customer' = 'terminal') {
    const month = parseMonthKey(monthKey);
    const window = utcMonthWindow(month.year, month.month);
    const wallet = await this.ensureWallet();
    const segments = await this.segmentsInWindow(window.from, window.to);

    const byAccount = new Map<string, { customerId: string; ms: number; segments: number }>();
    for (const segment of segments) {
      const id = String(segment.brokerAccountId);
      const row = byAccount.get(id) ?? { customerId: String(segment.customerId), ms: 0, segments: 0 };
      row.ms += sumUsageMs([segment], window.from, window.to);
      row.segments += 1;
      byAccount.set(id, row);
    }
    const accountIds = [...byAccount.keys()].map((id) => new Types.ObjectId(id));
    const customerIds = [...new Set([...byAccount.values()].map((row) => row.customerId))].map((id) => new Types.ObjectId(id));
    const [sessionRows, userRows] = await Promise.all([
      this.sessions.find({ brokerAccountId: { $in: accountIds } }).lean().exec(),
      this.users.find({ _id: { $in: customerIds } }).select('email').lean().exec(),
    ]);
    const sessionByAccount = new Map(sessionRows.map((row) => [String(row.brokerAccountId), row]));
    const emailById = new Map(userRows.map((row) => [String(row._id), row.email]));
    const rate = wallet.ratePerTerminalHour;
    const cost = (ms: number) => round2((ms / MS_PER_HOUR) * rate);

    const terminals = [...byAccount.entries()].map(([accountId, row]) => {
      const session = sessionByAccount.get(accountId);
      return {
        brokerAccountId: accountId,
        customerId: row.customerId,
        customerEmail: emailById.get(row.customerId) ?? null,
        brokerName: session?.brokerName ?? null,
        accountLogin: session?.accountLogin ?? null,
        platform: session?.platform ?? null,
        connectedHours: round2(row.ms / MS_PER_HOUR),
        sessions: row.segments,
        estimatedCost: cost(row.ms),
      };
    }).sort((a, b) => b.connectedHours - a.connectedHours);

    const totalMs = [...byAccount.values()].reduce((sum, row) => sum + row.ms, 0);
    const base = {
      month: month.key,
      currency: wallet.currency,
      ratePerTerminalHour: rate,
      totalConnectedHours: round2(totalMs / MS_PER_HOUR),
      totalEstimatedCost: cost(totalMs),
      note: 'Estimated from recorded connected time. Reconcile against the provider invoice.',
    };
    if (groupBy === 'terminal') return { ...base, groupBy, rows: terminals };

    const byCustomer = new Map<string, { customerId: string; customerEmail: string | null; terminals: number; ms: number }>();
    for (const [, row] of byAccount) {
      const entry = byCustomer.get(row.customerId)
        ?? { customerId: row.customerId, customerEmail: emailById.get(row.customerId) ?? null, terminals: 0, ms: 0 };
      entry.terminals += 1;
      entry.ms += row.ms;
      byCustomer.set(row.customerId, entry);
    }
    const customers = [...byCustomer.values()]
      .map((row) => ({
        customerId: row.customerId,
        customerEmail: row.customerEmail,
        terminals: row.terminals,
        connectedHours: round2(row.ms / MS_PER_HOUR),
        estimatedCost: cost(row.ms),
      }))
      .sort((a, b) => b.connectedHours - a.connectedHours);
    return { ...base, groupBy, rows: customers };
  }

  // ── Reconciliation ───────────────────────────────────────────────────────

  async createReconciliation(actorId: string, input: CreateReconciliationDto) {
    const month = parseMonthKey(input.month);
    const window = utcMonthWindow(month.year, month.month);
    if (window.to.getTime() > Date.now()) {
      throw new ConflictException('Only completed months can be reconciled.');
    }
    const existing = await this.reconciliations.findOne({ month: month.key }).exec();
    if (existing) throw new ConflictException(`Month ${month.key} is already reconciled.`);

    const wallet = await this.ensureWallet();
    const usageMs = await this.usageMsBetween(window.from, window.to);
    const result = reconcileMonth({
      usageHours: usageMs / MS_PER_HOUR,
      ratePerTerminalHour: wallet.ratePerTerminalHour,
      providerReportedCost: input.providerReportedCost,
      tolerance: wallet.reconciliationTolerance,
    });
    const actor = new Types.ObjectId(actorId);
    try {
      // The reconciliation row goes first: its unique `month` index stops a concurrent duplicate before
      // any ledger debit is written (this matters when transactions are unavailable).
      const saved = await this.withOptionalTransaction(async (session) => {
        const [row] = await this.reconciliations.create([{
          month: month.key,
          currency: wallet.currency,
          ratePerTerminalHour: wallet.ratePerTerminalHour,
          ...result,
          providerReportedHours: input.providerReportedHours,
          notes: input.notes?.trim() || undefined,
          reconciledBy: actor,
        }], { session });
        const [entry] = await this.ledger.create([{
          type: 'provider_charge',
          amount: -result.providerReportedCost,
          currency: wallet.currency,
          month: month.key,
          refId: row._id,
          note: `MRPC provider charges for ${month.key}`,
          createdBy: actor,
        }], { session });
        row.ledgerEntryId = entry._id;
        await row.save({ session });
        return row;
      });
      await this.recordAudit(actorId, 'company_billing.reconcile', { month: month.key, ...result });
      if (!result.withinTolerance) {
        this.logger.warn(
          `MRPC reconciliation ${month.key}: variance ${result.variance} ${wallet.currency} (${Math.round(result.varianceRatio * 100)} %) exceeds tolerance.`,
        );
      }
      return this.toPublicReconciliation(saved.toObject());
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) {
        throw new ConflictException(`Month ${month.key} is already reconciled.`);
      }
      throw error;
    }
  }

  async listReconciliations(page: number, limit: number, skip: number) {
    const [rows, total] = await Promise.all([
      this.reconciliations.find().sort({ month: -1 }).skip(skip).limit(limit).lean().exec(),
      this.reconciliations.countDocuments().exec(),
    ]);
    return paged(rows.map((row) => this.toPublicReconciliation(row)), total, page, limit);
  }

  // ── Low balance alerts ───────────────────────────────────────────────────

  async checkLowBalance(): Promise<void> {
    try {
      this.lease = (this.lease && (await this.locks.renew(this.lease, ALERT_INTERVAL_MS * 2)))
        ? this.lease
        : (await this.locks.tryAcquire(ALERT_LEASE_KEY, ALERT_INTERVAL_MS * 2)) ?? undefined;
      if (!this.lease) return;
      const wallet = await this.getWallet();
      if (!wallet.estimate.lowBalance) return;
      const claimed = await this.wallets.findOneAndUpdate(
        {
          key: COMPANY_WALLET_KEY,
          $or: [
            { lastLowBalanceAlertAt: { $exists: false } },
            { lastLowBalanceAlertAt: { $lt: new Date(Date.now() - ALERT_REPEAT_MS) } },
          ],
        },
        { $set: { lastLowBalanceAlertAt: new Date() } },
      ).exec();
      if (!claimed) return;
      const message = `Estimated MRPC balance ${wallet.estimate.estimatedBalance} ${wallet.currency} is at or below the `
        + `${wallet.lowBalanceThreshold} ${wallet.currency} threshold. Check the provider balance and recharge.`;
      this.logger.warn(message);
      const admins = await this.users.find({ role: 'super_admin' }).select('_id').lean().exec();
      for (const admin of admins) {
        this.push.notifyOwner(String(admin._id), {
          title: 'MRPC balance low',
          body: message,
          kind: 'warn',
          source: 'broker',
          dedupKey: `mrpc-low-balance:${new Date().toISOString().slice(0, 13)}`,
        });
      }
    } catch (error) {
      this.logger.warn(`Low balance check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // ── Internals ────────────────────────────────────────────────────────────

  private async ensureWallet(): Promise<CompanyWalletDocument> {
    const wallet = await this.wallets.findOneAndUpdate(
      { key: COMPANY_WALLET_KEY },
      { $setOnInsert: { key: COMPANY_WALLET_KEY } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).exec();
    return wallet as CompanyWalletDocument;
  }

  private async segmentsInWindow(from: Date, to: Date) {
    return this.segments.find({
      startedAt: { $lt: to },
      $or: [{ open: true }, { endedAt: { $gte: from } }],
    }).lean().exec();
  }

  private async usageMsBetween(from: Date, to: Date): Promise<number> {
    return sumUsageMs(await this.segmentsInWindow(from, to), from, to);
  }

  private async firstSegmentStart(): Promise<Date | undefined> {
    const first = await this.segments.findOne().sort({ startedAt: 1 }).select('startedAt').lean().exec();
    return first?.startedAt;
  }

  /** Multi-document writes in a transaction when the deployment supports it (replica set / Atlas). */
  private async withOptionalTransaction<T>(work: (session: ClientSession | undefined) => Promise<T>): Promise<T> {
    try {
      return await this.connection.transaction((session) => work(session));
    } catch (error) {
      const code = (error as { code?: number })?.code;
      const message = error instanceof Error ? error.message : '';
      // 20 = IllegalOperation: standalone server without transaction / retryable-write support.
      if (
        code === 20
        || /Transaction numbers are only allowed|replica set|does not support retryable writes|transactions are not supported/i
          .test(message)
      ) {
        this.logger.warn('MongoDB transactions unavailable (standalone server); writing without a transaction.');
        return work(undefined);
      }
      throw error;
    }
  }

  private async recordAudit(actorId: string, action: string, details: Record<string, unknown>) {
    try {
      await this.audit.create({ actorUserId: new Types.ObjectId(actorId), action, details });
    } catch (error) {
      this.logger.warn(`Audit write failed (${action}): ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private toPublicReconciliation(row: UsageReconciliation & { _id: unknown; createdAt?: Date }) {
    return {
      id: String(row._id),
      month: row.month,
      currency: row.currency,
      estimatedHours: row.estimatedHours,
      ratePerTerminalHour: row.ratePerTerminalHour,
      estimatedCost: row.estimatedCost,
      providerReportedCost: row.providerReportedCost,
      providerReportedHours: row.providerReportedHours ?? null,
      variance: row.variance,
      varianceRatio: row.varianceRatio,
      withinTolerance: row.withinTolerance,
      notes: row.notes ?? null,
      reconciledBy: String(row.reconciledBy),
      createdAt: row.createdAt ?? null,
    };
  }
}
