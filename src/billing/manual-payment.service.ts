import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as QRCode from 'qrcode';
import { BillingService, type BillingPlan } from './billing.service';
import { SubmitManualPaymentDto } from './dto/submit-manual-payment.dto';
import { PaymentRequest } from './payment-request.schema';
import { InvoiceService, type GstBuyer } from './invoice.service';
import { PlanId } from './subscription.schema';

const MANUAL_STEPS = [
  'Check the plan or add-on and the amount shown with the QR.',
  'Scan the UPI QR — amount on QR must match the plan (INR).',
  'Complete payment in your UPI app (GPay / PhonePe / Paytm / bank).',
  'Copy the UTR / reference number and note payer name as shown in the app.',
  'Upload a screenshot of the successful payment screen.',
  'Submit for review — the owner will verify and activate your plan.',
];

const SCREENSHOT_MAX_BYTES = 1_800_000;

@Injectable()
export class ManualPaymentService {
  constructor(
    private readonly config: ConfigService,
    private readonly billing: BillingService,
    @InjectModel(PaymentRequest.name) private readonly requests: Model<PaymentRequest>,
    private readonly invoices: InvoiceService,
  ) {}

  private readonly logger = new Logger(ManualPaymentService.name);

  getManualConfigPayload() {
    const upiId = this.config.get<string>('MANUAL_PAYMENT_UPI_ID')?.trim() ?? '';
    const payeeName = this.config.get<string>('MANUAL_PAYMENT_PAYEE_NAME')?.trim() || 'Trade Nexus AI';
    return {
      steps: MANUAL_STEPS,
      upiConfigured: Boolean(upiId),
      payeeName,
      upiIdMasked: upiId ? this.maskUpi(upiId) : '',
      note: 'Plan activates only after owner approves your UTR and screenshot.',
    };
  }

  isManualBillingActive(): boolean {
    const explicit = this.config.get<string>('BILLING_MODE')?.trim().toLowerCase();
    if (explicit) return explicit === 'manual';
    return !this.config.get<string>('STRIPE_SECRET_KEY')?.trim();
  }

  /** Quote for any plan or add-on the owner has made available (active). */
  async quotePlan(userId: string, planId: PlanId, buyer: GstBuyer = {}) {
    const plan = await this.requirePlan(planId);
    if (!(plan.priceMonthlyInr > 0)) {
      throw new BadRequestException(`${plan.name} has no price yet.`);
    }
    if (plan.kind === 'addon') await this.billing.assertCanBuyAddon(userId, plan.name);
    const priceInr = plan.priceMonthlyInr;
    // GST (when the owner has turned it on) is added on top; the QR asks for the total.
    const tax = await this.invoices.quoteGst(priceInr, buyer);
    const amountInr = tax?.totalInr ?? priceInr;
    const upiId = this.config.get<string>('MANUAL_PAYMENT_UPI_ID')?.trim();
    if (!upiId) {
      throw new BadRequestException('Manual UPI is not configured on the server (MANUAL_PAYMENT_UPI_ID).');
    }
    const payeeName = this.config.get<string>('MANUAL_PAYMENT_PAYEE_NAME')?.trim() || 'Trade Nexus AI';
    const reference = `TNEXUS${userId.slice(-6)}${planId}`.toUpperCase();
    const upiUri = this.buildUpiUri({
      upiId,
      payeeName,
      amountInr,
      note: `${plan.name} ${reference}`,
    });
    const qrDataUrl = await QRCode.toDataURL(upiUri, { margin: 2, width: 280 });

    return {
      planId,
      kind: plan.kind,
      planName: plan.name,
      amountInr,
      priceInr,
      tax: tax ?? null,
      currency: 'INR',
      steps: MANUAL_STEPS,
      upiUri,
      qrDataUrl,
      payeeName,
      upiIdMasked: this.maskUpi(upiId),
      reference,
    };
  }

  async submit(userId: string, userEmail: string, input: SubmitManualPaymentDto) {
    if (!this.isManualBillingActive()) {
      throw new BadRequestException('Manual payment is not enabled.');
    }
    this.assertScreenshotSize(input.screenshotDataUrl);
    const quote = await this.quotePlan(userId, input.planId, {
      stateCode: input.buyerStateCode,
      gstin: input.buyerGstin,
    });
    const existing = await this.requests
      .findOne({ userId: new Types.ObjectId(userId), status: 'pending' })
      .lean()
      .exec();
    if (existing) {
      throw new BadRequestException('You already have a pending payment under review.');
    }

    const doc = await this.requests.create({
      userId: new Types.ObjectId(userId),
      userEmail: userEmail.trim().toLowerCase(),
      planId: input.planId,
      kind: quote.kind,
      amountInr: quote.amountInr,
      ...(quote.tax ? { tax: quote.tax } : {}),
      payerName: input.payerName.trim(),
      utr: input.utr.trim().toUpperCase(),
      screenshotDataUrl: input.screenshotDataUrl,
      status: 'pending',
    });

    return {
      id: String(doc._id),
      status: doc.status,
      planId: doc.planId,
      message: 'Submitted for owner review. You will keep your current plan until approval.',
    };
  }

  async listMine(userId: string) {
    const rows = await this.requests
      .find({ userId: new Types.ObjectId(userId) })
      .sort({ createdAt: -1 })
      .limit(100)
      .select('-screenshotDataUrl')
      .lean()
      .exec();
    return rows.map((row) => ({
      id: String(row._id),
      planId: row.planId,
      kind: row.kind ?? 'plan',
      amountInr: row.amountInr,
      payerName: row.payerName,
      utr: row.utr,
      status: row.status,
      reviewNote: row.reviewNote,
      createdAt: (row as { createdAt?: Date }).createdAt,
      reviewedAt: row.reviewedAt,
    }));
  }

  async listForAdmin(status: 'pending' | 'approved' | 'rejected' | 'all' = 'pending', limit = 40) {
    const filter = status === 'all' ? {} : { status };
    const capped = Math.min(Math.max(limit, 1), 100);
    const rows = await this.requests
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(capped)
      .lean()
      .exec();
    return rows.map((row) => ({
      id: String(row._id),
      userId: String(row.userId),
      userEmail: row.userEmail,
      planId: row.planId,
      kind: row.kind ?? 'plan',
      amountInr: row.amountInr,
      payerName: row.payerName,
      utr: row.utr,
      status: row.status,
      reviewNote: row.reviewNote,
      screenshotDataUrl: row.screenshotDataUrl,
      createdAt: (row as { createdAt?: Date }).createdAt,
      reviewedAt: row.reviewedAt,
    }));
  }

  /**
   * Approves once: the pending → approved change is one conditional update, so two clicks (or two
   * admins) cannot activate the plan twice. If activation fails, the request goes back to pending.
   */
  async approve(actorUserId: string, requestId: string, note?: string) {
    await this.requireRequest(requestId);
    const row = await this.requests
      .findOneAndUpdate(
        { _id: new Types.ObjectId(requestId), status: 'pending' },
        {
          $set: {
            status: 'approved',
            reviewedByUserId: new Types.ObjectId(actorUserId),
            reviewedAt: new Date(),
            reviewNote: note?.trim() || 'Approved',
          },
        },
        { returnDocument: 'after' },
      )
      .exec();
    if (!row) {
      throw new BadRequestException('This payment request was already reviewed.');
    }
    try {
      const subscription = row.kind === 'addon'
        ? await this.billing.grantAddon(String(row.userId), row.planId, { source: 'payment' })
        : await this.billing.selectPlan(String(row.userId), row.planId);
      // The plan is already active; an invoice failure must not undo that. Startup backfill retries it.
      try {
        const sub = subscription as { currentPeriodEnd?: Date; addons?: Array<{ planId: string; currentPeriodEnd?: Date }> };
        const end = row.kind === 'addon'
          ? sub.addons?.find((a) => a.planId === row.planId)?.currentPeriodEnd
          : sub.currentPeriodEnd;
        await this.invoices.issueForPayment(row.toObject() as never, { start: row.reviewedAt ?? new Date(), end: end ?? undefined });
      } catch (error) {
        this.logger.warn(`Invoice for payment ${requestId} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      return { requestId, status: 'approved', userId: String(row.userId), subscription };
    } catch (error) {
      await this.requests
        .updateOne(
          { _id: row._id, status: 'approved' },
          { $set: { status: 'pending' }, $unset: { reviewedByUserId: 1, reviewedAt: 1, reviewNote: 1 } },
        )
        .exec();
      throw error;
    }
  }

  async reject(actorUserId: string, requestId: string, note?: string) {
    await this.requireRequest(requestId);
    const row = await this.requests
      .findOneAndUpdate(
        { _id: new Types.ObjectId(requestId), status: 'pending' },
        {
          $set: {
            status: 'rejected',
            reviewedByUserId: new Types.ObjectId(actorUserId),
            reviewedAt: new Date(),
            reviewNote: note?.trim() || 'Rejected',
          },
        },
        { returnDocument: 'after' },
      )
      .exec();
    if (!row) {
      throw new BadRequestException('This payment request was already reviewed.');
    }
    return { requestId, status: 'rejected', userId: String(row.userId) };
  }

  private async requireRequest(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid request id.');
    const row = await this.requests.findById(id).exec();
    if (!row) throw new NotFoundException('Payment request not found.');
    return row;
  }

  private async requirePlan(planId: PlanId): Promise<BillingPlan> {
    const [plans, addons] = await Promise.all([this.billing.listPlans(), this.billing.listAddons()]);
    const plan = [...plans, ...addons].find((p) => p.id === planId);
    if (!plan) throw new BadRequestException('Unknown plan.');
    return plan;
  }

  private maskUpi(upiId: string): string {
    const at = upiId.indexOf('@');
    if (at <= 2) return upiId;
    return `${upiId.slice(0, 2)}••••${upiId.slice(at)}`;
  }

  private buildUpiUri(input: { upiId: string; payeeName: string; amountInr: number; note: string }) {
    const params = new URLSearchParams({
      pa: input.upiId,
      pn: input.payeeName.slice(0, 50),
      am: input.amountInr.toFixed(2),
      cu: 'INR',
      tn: input.note.slice(0, 80),
    });
    return `upi://pay?${params.toString()}`;
  }

  private assertScreenshotSize(dataUrl: string) {
    const base64 = dataUrl.split(',')[1] ?? '';
    const bytes = Math.ceil((base64.length * 3) / 4);
    if (bytes > SCREENSHOT_MAX_BYTES) {
      throw new BadRequestException('Screenshot is too large. Use a smaller image (under ~1.5 MB).');
    }
  }
}