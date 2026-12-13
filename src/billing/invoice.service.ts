import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { Model, Types } from 'mongoose';
import { processHasRole } from '../modules/platform/process-roles';
import { BillingPlanService } from './billing-plan.service';
import { Invoice, InvoiceCounter, InvoiceSeller, InvoiceSettings } from './invoice.schema';
import {
  computeGst,
  GST_STATES,
  type GstBreakdown,
  type GstConfig,
  isGstStateCode,
  isValidGstin,
  normalizeGstin,
  SAC_PATTERN,
} from './gst.util';
import { escapeRegex, financialYearOf, formatInvoiceNo, istMonthKey } from './invoice.util';
import { PaymentRequest } from './payment-request.schema';

export type InvoiceSettingsInput = Partial<Omit<InvoiceSeller, never>> & {
  gstEnabled?: boolean;
  gstin?: string;
  gstStateCode?: string;
  gstRatePercent?: number;
  sacCode?: string;
};

/** Buyer details needed to charge GST (state = place of supply). */
export type GstBuyer = { stateCode?: string; gstin?: string };

type IssueInput = {
  userId: string;
  customerName: string;
  customerEmail: string;
  kind: 'plan' | 'addon';
  planId: string;
  periodStart?: Date;
  periodEnd?: Date;
  amountInr: number;
  method: 'upi' | 'razorpay' | 'complimentary';
  source: 'payment' | 'owner_grant';
  sourceKey: string;
  paymentRequestId?: Types.ObjectId;
  utr?: string;
  payerName?: string;
  issuedAt?: Date;
  note?: string;
  /** GST breakdown when GST was charged; amountInr is then the total incl. GST. */
  tax?: GstBreakdown;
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

  /** Owner view: seller details plus the GST settings. */
  async getOwnerSettings() {
    const [seller, gst] = await Promise.all([this.getSettings(), this.getGstConfig()]);
    return {
      ...seller,
      gstEnabled: gst.enabled,
      gstin: gst.gstin,
      gstStateCode: gst.stateCode,
      gstRatePercent: gst.ratePercent,
      sacCode: gst.sacCode,
      gstStates: GST_STATES,
    };
  }

  async updateSettings(input: InvoiceSettingsInput) {
    const set: Record<string, string | number | boolean> = {};
    for (const key of ['name', 'address', 'email', 'phone', 'pan', 'footer'] as const) {
      if (input[key] !== undefined) set[key] = String(input[key]).trim();
    }

    // GST: validate the settings as they will be after this update.
    const current = await this.getGstConfig();
    const next: GstConfig = {
      enabled: input.gstEnabled ?? current.enabled,
      gstin: input.gstin !== undefined ? normalizeGstin(input.gstin) : current.gstin,
      stateCode: current.stateCode,
      ratePercent: input.gstRatePercent ?? current.ratePercent,
      sacCode: input.sacCode !== undefined ? String(input.sacCode).trim() : current.sacCode,
    };
    if (next.gstin && !isValidGstin(next.gstin)) {
      throw new BadRequestException('GSTIN is not valid (15 characters, e.g. 27ABCDE1234F1Z5).');
    }
    // The seller's state is the GSTIN's first two digits; without a GSTIN the owner may still pick one.
    next.stateCode = next.gstin ? next.gstin.slice(0, 2) : (input.gstStateCode ?? current.stateCode);
    if (next.stateCode && !isGstStateCode(next.stateCode)) {
      throw new BadRequestException('Unknown GST state code.');
    }
    if (next.sacCode && !SAC_PATTERN.test(next.sacCode)) {
      throw new BadRequestException('SAC code must be 4–8 digits.');
    }
    if (!(next.ratePercent >= 0 && next.ratePercent <= 40)) {
      throw new BadRequestException('GST rate must be between 0 and 40%.');
    }
    if (next.enabled && (!next.gstin || !next.sacCode || !(next.ratePercent > 0))) {
      throw new BadRequestException(
        'To turn GST on, set a valid GSTIN, the SAC code and the rate. Without GST registration you may not charge GST.',
      );
    }
    Object.assign(set, {
      gstEnabled: next.enabled,
      gstin: next.gstin,
      gstStateCode: next.stateCode,
      gstRatePercent: next.ratePercent,
      sacCode: next.sacCode,
    });
    await this.settingsModel.updateOne({ _id: SETTINGS_ID }, { $set: set }, { upsert: true }).exec();
    return this.getOwnerSettings();
  }

  // ── GST ──────────────────────────────────────────────────────────────

  async getGstConfig(): Promise<GstConfig> {
    const row = await this.settingsModel.findById(SETTINGS_ID).lean().exec();
    const rate = Number(row?.gstRatePercent);
    return {
      enabled: Boolean(row?.gstEnabled),
      gstin: row?.gstin ?? '',
      stateCode: row?.gstStateCode ?? '',
      ratePercent: Number.isFinite(rate) ? rate : 18,
      sacCode: row?.sacCode ?? '',
    };
  }

  /** What checkout screens need: is GST on, at what rate, and the list of states to pick from. */
  async getPublicGst() {
    const gst = await this.getGstConfig();
    return {
      enabled: gst.enabled,
      ratePercent: gst.enabled ? gst.ratePercent : 0,
      sellerStateCode: gst.enabled ? gst.stateCode : '',
      states: GST_STATES,
    };
  }

  /**
   * GST for a sale of `taxableInr`, or undefined when GST is off. When on, the buyer's state is
   * required (place of supply); a buyer GSTIN, if given, must be valid and from that state.
   */
  async quoteGst(taxableInr: number, buyer: GstBuyer = {}): Promise<GstBreakdown | undefined> {
    const gst = await this.getGstConfig();
    if (!gst.enabled) return undefined;
    const stateCode = String(buyer.stateCode ?? '').trim();
    if (!isGstStateCode(stateCode)) {
      throw new BadRequestException('Select your state to calculate GST.');
    }
    const gstin = normalizeGstin(buyer.gstin);
    if (gstin) {
      if (!isValidGstin(gstin)) throw new BadRequestException('Your GSTIN is not valid.');
      if (gstin.slice(0, 2) !== stateCode) {
        throw new BadRequestException('Your GSTIN belongs to a different state than the one selected.');
      }
    }
    return computeGst(taxableInr, gst, { stateCode, gstin });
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
        method: input.method,
        source: input.source,
        sourceKey: input.sourceKey,
        paymentRequestId: input.paymentRequestId,
        utr: input.utr,
        payerName: input.payerName,
        issuedAt,
        seller: await this.getSettings(),
        note: input.note,
        ...(input.tax ? { tax: input.tax } : {}),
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
      payerName: string;
      utr: string;
      reviewedAt?: Date;
      tax?: GstBreakdown;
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
      method: 'upi',
      source: 'payment',
      sourceKey: `payment:${String(request._id)}`,
      paymentRequestId: request._id,
      utr: request.utr,
      payerName: request.payerName,
      issuedAt: request.reviewedAt ?? new Date(),
      tax: request.tax,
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
      this.invoices.find(filter).select('issuedAt amountInr source').lean().exec(),
    ]);
    const byMonth = new Map<string, { month: string; count: number; amountInr: number }>();
    let amountInr = 0;
    for (const r of sums) {
      amountInr += r.amountInr;
      const key = istMonthKey(r.issuedAt);
      const m = byMonth.get(key) ?? { month: key, count: 0, amountInr: 0 };
      m.count += 1;
      m.amountInr += r.amountInr;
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
      method: r.method,
      source: r.source,
      utr: r.utr,
      payerName: r.payerName,
      issuedAt: r.issuedAt,
      seller: r.seller,
      note: r.note,
      tax: r.tax ?? null,
      status: 'paid' as const,
    };
  }
}
