import { ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { processHasRole } from '../modules/platform/process-roles';
import { BillingPlanService } from './billing-plan.service';
import { Invoice, InvoiceCounter, InvoiceSeller, InvoiceSettings } from './invoice.schema';
import { escapeRegex, financialYearOf, formatInvoiceNo, istMonthKey } from './invoice.util';
import { PaymentRequest } from './payment-request.schema';

export type InvoiceSettingsInput = Partial<Omit<InvoiceSeller, never>>;

type IssueInput = {
  userId: string;
  customerName: string;
  customerEmail: string;
  kind: 'plan' | 'addon';
  planId: string;
  periodStart?: Date;
  periodEnd?: Date;
  amountInr: number;
  amountUsd: number;
  method: 'upi' | 'complimentary';
  source: 'payment' | 'owner_grant';
  sourceKey: string;
  paymentRequestId?: Types.ObjectId;
  utr?: string;
  payerName?: string;
  issuedAt?: Date;
  note?: string;
};

export type InvoiceListQuery = {
  from?: string;
  to?: string;
  source?: 'payment' | 'owner_grant';
  q?: string;
};

const SETTINGS_ID = 'default';

@Injectable()
export class InvoiceService implements OnApplicationBootstrap {
  private readonly logger = new Logger(InvoiceService.name);

  constructor(
    @InjectModel(Invoice.name) private readonly invoices: Model<Invoice>,
    @InjectModel(InvoiceCounter.name) private readonly counters: Model<InvoiceCounter>,
    @InjectModel(InvoiceSettings.name) private readonly settingsModel: Model<InvoiceSettings>,
    @InjectModel(PaymentRequest.name) private readonly requests: Model<PaymentRequest>,
    private readonly plans: BillingPlanService,
    private readonly config: ConfigService,
  ) {}

  /** Issue invoices for UPI payments approved before invoices existed (API process only). */
  async onApplicationBootstrap() {
    if (!processHasRole('api')) return;
    try {
      const done = await this.backfillApprovedPayments();
      if (done > 0) this.logger.log(`Issued ${done} invoice(s) for earlier approved payments.`);
    } catch (error) {
      this.logger.warn(`Invoice backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // ── Settings ─────────────────────────────────────────────────────────

  async getSettings(): Promise<InvoiceSeller> {
    const row = await this.settingsModel.findById(SETTINGS_ID).lean().exec();
    const fallbackName = this.config.get<string>('MANUAL_PAYMENT_PAYEE_NAME')?.trim() || 'Trade Nexus AI';
    return {
      name: row?.name?.trim() || fallbackName,
      address: row?.address ?? '',
      email: row?.email ?? '',
      phone: row?.phone ?? '',
      pan: row?.pan ?? '',
      footer: row?.footer ?? '',
    };
  }

  async updateSettings(input: InvoiceSettingsInput): Promise<InvoiceSeller> {
    const set: Record<string, string> = {};
    for (const key of ['name', 'address', 'email', 'phone', 'pan', 'footer'] as const) {
      if (input[key] !== undefined) set[key] = String(input[key]).trim();
    }
    await this.settingsModel.updateOne({ _id: SETTINGS_ID }, { $set: set }, { upsert: true }).exec();
    return this.getSettings();
  }

  // ── Issuing ──────────────────────────────────────────────────────────

  /**
   * Issue one invoice. Idempotent by `sourceKey`: a second call returns the first invoice.
   * The number is taken only after the duplicate check, so retries do not leave gaps.
   */
  async issue(input: IssueInput) {
    const existing = await this.invoices.findOne({ sourceKey: input.sourceKey }).lean().exec();
    if (existing) return existing;
    const issuedAt = input.issuedAt ?? new Date();
    const financialYear = financialYearOf(issuedAt);
    const counter = await this.counters
      .findOneAndUpdate({ _id: financialYear }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' })
      .lean()
      .exec();
    const seq = counter?.seq ?? 1;
    const plan = await this.plans.getPlan(input.planId, { includeInactive: true }).catch(() => undefined);
    const planName = plan?.name ?? input.planId;
    const description =
      input.method === 'complimentary'
        ? `${planName} (${input.kind === 'addon' ? 'add-on' : 'plan'}) — complimentary`
        : `${planName} (${input.kind === 'addon' ? 'add-on' : 'plan'})`;
    try {
      const doc = await this.invoices.create({
        invoiceNo: formatInvoiceNo(financialYear, seq),
        financialYear,
        seq,
        userId: new Types.ObjectId(input.userId),
        customerName: input.customerName.trim() || input.customerEmail,
        customerEmail: input.customerEmail,
        kind: input.kind,
        planId: input.planId,
        description,
        periodStart: input.periodStart,
        periodEnd: input.periodEnd,
        amountInr: Math.max(0, Math.round(input.amountInr * 100) / 100),
        amountUsd: Math.max(0, Math.round(input.amountUsd * 100) / 100),
        method: input.method,
        source: input.source,
        sourceKey: input.sourceKey,
        paymentRequestId: input.paymentRequestId,
        utr: input.utr,
        payerName: input.payerName,
        issuedAt,
        seller: await this.getSettings(),
        note: input.note,
      });
      return doc.toObject();
    } catch (error) {
      // Lost a race on the same sourceKey: return the winner's invoice.
      if ((error as { code?: number })?.code === 11000) {
        const winner = await this.invoices.findOne({ sourceKey: input.sourceKey }).lean().exec();
        if (winner) return winner;
      }
      throw error;
    }
  }

  /** Invoice for an approved UPI payment request. */
  async issueForPayment(
    request: {
      _id: Types.ObjectId;
      userId: Types.ObjectId;
      userEmail: string;
      planId: string;
      kind?: 'plan' | 'addon';
      amountInr: number;
      amountUsd: number;
      payerName: string;
      utr: string;
      reviewedAt?: Date;
    },
    period?: { start?: Date; end?: Date },
  ) {
    return this.issue({
      userId: String(request.userId),
      customerName: request.payerName || request.userEmail,
      customerEmail: request.userEmail,
      kind: request.kind ?? 'plan',
      planId: request.planId,
      periodStart: period?.start,
      periodEnd: period?.end,
      amountInr: request.amountInr,
      amountUsd: request.amountUsd,
      method: 'upi',
      source: 'payment',
      sourceKey: `payment:${String(request._id)}`,
      paymentRequestId: request._id,
      utr: request.utr,
      payerName: request.payerName,
      issuedAt: request.reviewedAt ?? new Date(),
    });
  }

  /** ₹0 invoice for days or an add-on given by the owner. */
  async issueComplimentary(input: {
    userId: string;
    customerEmail: string;
    kind: 'plan' | 'addon';
    planId: string;
    periodStart?: Date;
    periodEnd?: Date;
    note?: string;
  }) {
    return this.issue({
      ...input,
      customerName: input.customerEmail,
      amountInr: 0,
      amountUsd: 0,
      method: 'complimentary',
      source: 'owner_grant',
      sourceKey: `grant:${randomUUID()}`,
    });
  }

  /**
   * ₹0 invoice for the free plan a new customer gets on signup. One per customer: the key is the
   * customer id, so a retry or a second call returns the same invoice.
   */
  async issueSignup(input: { userId: string; customerEmail: string; planId: string; periodStart: Date; periodEnd?: Date; note?: string }) {
    return this.issue({
      userId: input.userId,
      customerName: input.customerEmail,
      customerEmail: input.customerEmail,
      kind: 'plan',
      planId: input.planId,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      amountInr: 0,
      amountUsd: 0,
      method: 'complimentary',
      source: 'owner_grant',
      sourceKey: `signup:${input.userId}`,
      issuedAt: input.periodStart,
      note: input.note ?? 'Free plan on signup',
    });
  }

  async backfillApprovedPayments(): Promise<number> {
    const issuedKeys = new Set(
      (await this.invoices.find({ source: 'payment' }).select('sourceKey').lean().exec()).map((r) => r.sourceKey),
    );
    const approved = await this.requests
      .find({ status: 'approved' })
      .select('-screenshotDataUrl')
      .sort({ reviewedAt: 1, createdAt: 1 })
      .lean()
      .exec();
    let count = 0;
    for (const row of approved) {
      if (issuedKeys.has(`payment:${String(row._id)}`)) continue;
      await this.issueForPayment(row as never);
      count += 1;
    }
    return count;
  }

  // ── Reading ──────────────────────────────────────────────────────────

  async listMine(userId: string) {
    const rows = await this.invoices
      .find({ userId: new Types.ObjectId(userId) })
      .sort({ issuedAt: -1 })
      .limit(200)
      .lean()
      .exec();
    return rows.map((r) => this.serialize(r));
  }

  /** A customer may read only their own invoices; the owner may read any. */
  async getForViewer(viewer: { id: string; role?: string }, invoiceId: string) {
    if (!Types.ObjectId.isValid(invoiceId)) throw new NotFoundException('Invoice not found.');
    const row = await this.invoices.findById(invoiceId).lean().exec();
    if (!row) throw new NotFoundException('Invoice not found.');
    if (viewer.role !== 'super_admin' && String(row.userId) !== viewer.id) {
      throw new ForbiddenException('This invoice belongs to another account.');
    }
    return this.serialize(row);
  }

  async listForOwner(query: InvoiceListQuery, page: number, limit: number, skip: number) {
    const filter: Record<string, unknown> = {};
    const range: Record<string, Date> = {};
    if (query.from) range.$gte = new Date(`${query.from}T00:00:00+05:30`);
    if (query.to) range.$lte = new Date(`${query.to}T23:59:59.999+05:30`);
    if (Object.keys(range).length) filter.issuedAt = range;
    if (query.source) filter.source = query.source;
    if (query.q?.trim()) {
      const re = new RegExp(escapeRegex(query.q.trim()), 'i');
      filter.$or = [{ invoiceNo: re }, { customerEmail: re }, { customerName: re }, { utr: re }, { planId: re }];
    }
    const [rows, total, sums] = await Promise.all([
      this.invoices.find(filter).sort({ issuedAt: -1 }).skip(skip).limit(limit).lean().exec(),
      this.invoices.countDocuments(filter).exec(),
      this.invoices.find(filter).select('issuedAt amountInr amountUsd source').lean().exec(),
    ]);
    const byMonth = new Map<string, { month: string; count: number; amountInr: number; amountUsd: number }>();
    let amountInr = 0;
    let amountUsd = 0;
    for (const r of sums) {
      amountInr += r.amountInr;
      amountUsd += r.amountUsd;
      const key = istMonthKey(r.issuedAt);
      const m = byMonth.get(key) ?? { month: key, count: 0, amountInr: 0, amountUsd: 0 };
      m.count += 1;
      m.amountInr += r.amountInr;
      m.amountUsd += r.amountUsd;
      byMonth.set(key, m);
    }
    return {
      rows: rows.map((r) => this.serialize(r)),
      total,
      page,
      limit,
      totals: {
        count: sums.length,
        paidCount: sums.filter((r) => r.source === 'payment').length,
        amountInr: Math.round(amountInr * 100) / 100,
        amountUsd: Math.round(amountUsd * 100) / 100,
        byMonth: [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month)),
      },
    };
  }

  private serialize(r: Invoice & { _id: unknown; createdAt?: Date }) {
    return {
      id: String(r._id),
      invoiceNo: r.invoiceNo,
      financialYear: r.financialYear,
      userId: String(r.userId),
      customerName: r.customerName,
      customerEmail: r.customerEmail,
      kind: r.kind,
      planId: r.planId,
      description: r.description,
      periodStart: r.periodStart,
      periodEnd: r.periodEnd,
      amountInr: r.amountInr,
      amountUsd: r.amountUsd,
      method: r.method,
      source: r.source,
      utr: r.utr,
      payerName: r.payerName,
      issuedAt: r.issuedAt,
      seller: r.seller,
      note: r.note,
      status: 'paid' as const,
    };
  }
}
