import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BillingService, type BillingPlan } from '../billing.service';
import { InvoiceService, type GstBuyer } from '../invoice.service';
import { RazorpayOrder } from '../razorpay-order.schema';
import { PlanId } from '../subscription.schema';
import type { GatewayCheckoutResult } from '../payment-gateway.types';

const RAZORPAY_API = 'https://api.razorpay.com/v1';
const MIN_AMOUNT_PAISE = 100;
/** Deep links the mobile hosted page may return to: the installed app, or Expo Go in development. */
const MOBILE_RETURN_URL = /^(tradeaimobile|exps?):\/\/[^\s"'<>]*$/i;

export type HostedPage = { kind: 'html'; html: string };

export type RazorpayVerifyInput = {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
};

/**
 * Razorpay Standard Checkout: the API creates an order for a catalog plan (amount fixed server-side),
 * the browser opens the Razorpay modal, and the API activates the plan only after the
 * HMAC-SHA256(order_id|payment_id) signature matches. The webhook activates it too, in case the
 * browser closes before verify is called; activation runs once per order.
 */
@Injectable()
export class RazorpayGatewayService {
  private readonly logger = new Logger(RazorpayGatewayService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly billing: BillingService,
    private readonly invoices: InvoiceService,
    @InjectModel(RazorpayOrder.name) private readonly orders: Model<RazorpayOrder>,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.keyId() && this.keySecret());
  }

  setupHints(): string[] {
    return [
      'Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in trade-ai-api/.env',
      'Set RAZORPAY_WEBHOOK_SECRET for POST /billing/webhook/razorpay',
      'Set BILLING_MODE=razorpay to sell plans through Razorpay',
    ];
  }

  /** Gateway-service entry point; returns the order the browser needs to open the modal. */
  async createCheckout(userId: string, email: string, planId: PlanId, buyer: GstBuyer = {}): Promise<GatewayCheckoutResult> {
    const order = await this.createOrder(userId, email, planId, { buyer });
    return { gateway: 'razorpay', status: 'razorpay_order', orderId: order.order_id, razorpay: order };
  }

  async createOrder(
    userId: string,
    email: string,
    planId: PlanId,
    options: { channel?: 'web' | 'mobile'; returnUrl?: string; buyer?: GstBuyer } = {},
  ) {
    const keyId = this.keyId();
    const keySecret = this.keySecret();
    if (!keyId || !keySecret) {
      throw new BadRequestException('Razorpay is not configured. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.');
    }
    const plan = await this.requirePlan(planId);
    if (!(plan.priceMonthlyInr > 0)) {
      throw new BadRequestException(`${plan.name} has no price yet.`);
    }
    if (plan.kind === 'addon') await this.billing.assertCanBuyAddon(userId, plan.name);
    const priceInr = plan.priceMonthlyInr;
    // GST (when the owner has turned it on) is added on top of the plan price.
    const tax = await this.invoices.quoteGst(priceInr, options.buyer);
    const amountInr = tax?.totalInr ?? priceInr;
    const amountPaise = Math.round(amountInr * 100);
    if (amountPaise < MIN_AMOUNT_PAISE) {
      throw new BadRequestException('Amount must be at least ₹1 (100 paise).');
    }

    // Receipt: max 40 chars on Razorpay.
    const receipt = `tn_${userId.slice(-8)}_${Date.now().toString(36)}`.slice(0, 40);
    const payload = await this.razorpayPost<{ id?: string; amount?: number; currency?: string }>('/orders', {
      amount: amountPaise,
      currency: 'INR',
      receipt,
      notes: {
        userId,
        planId,
        kind: plan.kind,
        ...(tax ? { gstInr: String(tax.totalTaxInr), placeOfSupply: tax.placeOfSupply } : {}),
      },
    });
    if (!payload.id) {
      throw new InternalServerErrorException('Razorpay did not return an order id.');
    }

    await this.orders.create({
      orderId: payload.id,
      userId: new Types.ObjectId(userId),
      userEmail: email.trim().toLowerCase(),
      planId: plan.id,
      kind: plan.kind,
      amountInr,
      amountPaise,
      ...(tax ? { tax } : {}),
      currency: 'INR',
      status: 'created',
      channel: options.channel ?? 'web',
      returnUrl: options.returnUrl,
    });

    return {
      order_id: payload.id,
      amount: payload.amount ?? amountPaise,
      currency: payload.currency ?? 'INR',
      key_id: keyId,
      planId: plan.id,
      planName: plan.name,
      kind: plan.kind,
      amountInr,
      priceInr,
      tax: tax ?? null,
      email: email.trim().toLowerCase(),
    };
  }

  /** Called by the browser after the modal's success handler. Never trusts the client's amount or plan. */
  async verifyPayment(userId: string, input: RazorpayVerifyInput) {
    const orderId = input.razorpay_order_id?.trim();
    const paymentId = input.razorpay_payment_id?.trim();
    const signature = input.razorpay_signature?.trim();
    if (!orderId || !paymentId || !signature) {
      throw new BadRequestException('razorpay_order_id, razorpay_payment_id and razorpay_signature are required.');
    }
    const secret = this.keySecret();
    if (!secret) {
      throw new BadRequestException('Razorpay is not configured.');
    }
    const order = await this.orders.findOne({ orderId }).lean().exec();
    if (!order || String(order.userId) !== userId) {
      throw new NotFoundException('Order not found.');
    }
    if (!this.paymentSignatureValid(orderId, paymentId, signature)) {
      this.logger.warn(`Razorpay signature mismatch order=${orderId} user=${userId}`);
      throw new BadRequestException('Payment signature is invalid. The plan was not activated.');
    }
    const subscription = await this.activate(orderId, paymentId);
    return { verified: true, orderId, paymentId, planId: order.planId, kind: order.kind, subscription };
  }

  // ── Mobile: hosted checkout page in the in-app browser ─────────────────

  /**
   * Creates the order and returns the URL of the hosted page the app opens. The page URL carries
   * an HMAC so nobody can open (and read the email on) another customer's order by guessing ids.
   */
  async createMobileCheckout(
    userId: string,
    email: string,
    planId: PlanId,
    returnUrl: string,
    apiBase: string,
    buyer: GstBuyer = {},
  ) {
    if (!MOBILE_RETURN_URL.test(returnUrl ?? '')) {
      throw new BadRequestException('Invalid returnUrl.');
    }
    const order = await this.createOrder(userId, email, planId, { channel: 'mobile', returnUrl, buyer });
    const checkoutUrl = `${apiBase}/billing/razorpay-checkout/pay/${encodeURIComponent(order.order_id)}?t=${this.pageToken(order.order_id)}`;
    return { ...order, checkoutUrl };
  }

  /** The customer's own order, so the app can confirm activation after returning from the browser. */
  async getOrderStatus(userId: string, orderId: string) {
    const order = await this.orders.findOne({ orderId }).lean().exec();
    if (!order || String(order.userId) !== userId) {
      throw new NotFoundException('Order not found.');
    }
    return {
      orderId: order.orderId,
      status: order.status,
      planId: order.planId,
      kind: order.kind,
      paymentId: order.paymentId ?? null,
      paidAt: order.paidAt ?? null,
    };
  }

  /** GET /billing/razorpay-checkout/pay/:orderId — opens Razorpay Checkout with redirect to our callback. */
  async renderCheckoutPage(orderId: string, token: string | undefined, apiBase: string): Promise<HostedPage> {
    if (!token || !this.safeEqual(this.pageToken(orderId), token)) {
      return this.messagePage('Link expired', 'This payment link is not valid. Go back to the app and try again.');
    }
    const order = await this.orders.findOne({ orderId }).lean().exec();
    if (!order || order.channel !== 'mobile' || !order.returnUrl) {
      return this.messagePage('Order not found', 'Go back to the app and try again.');
    }
    if (order.status === 'paid') {
      return this.returnPage(order.returnUrl, { razorpay: 'success', order: orderId }, 'Payment already received', 'Your plan is active.');
    }
    const plan = await this.billing.getPlan(order.planId).catch(() => undefined);
    const options = {
      key: this.keyId(),
      amount: order.amountPaise,
      currency: order.currency,
      order_id: order.orderId,
      name: 'Trade Nexus AI',
      description: `${plan?.name ?? order.planId} (${order.kind === 'addon' ? 'add-on' : 'plan'})`,
      prefill: order.userEmail.includes('@') ? { email: order.userEmail } : { contact: order.userEmail },
      theme: { color: '#2563eb' },
      callback_url: `${apiBase}/billing/razorpay-checkout/callback`,
      redirect: true,
    };
    const cancelUrl = this.withQuery(order.returnUrl, { razorpay: 'cancelled', order: orderId });
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pay · Trade Nexus AI</title>${this.pageStyle()}</head>
<body><main>
<h1>${this.escape(plan?.name ?? order.planId)}</h1>
<p class="amount">₹${order.amountInr.toLocaleString('en-IN')}</p>
${order.tax ? `<p>Includes ${order.tax.ratePercent}% GST: ₹${order.tax.totalTaxInr.toLocaleString('en-IN')} on ₹${order.tax.taxableInr.toLocaleString('en-IN')}</p>` : ''}
<p id="msg">Opening secure Razorpay checkout…</p>
<button id="pay" type="button">Pay now</button>
<a class="secondary" href="${this.escape(cancelUrl)}">Cancel and return to app</a>
</main>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>
(function () {
  var options = ${this.jsonForScript(options)};
  var cancelUrl = ${this.jsonForScript(cancelUrl)};
  options.modal = { ondismiss: function () { window.location.href = cancelUrl; } };
  function open() {
    if (!window.Razorpay) { document.getElementById('msg').textContent = 'Could not load Razorpay. Check your internet and tap Pay now.'; return; }
    new window.Razorpay(options).open();
  }
  document.getElementById('pay').addEventListener('click', open);
  open();
})();
</script>
</body></html>`;
    return { kind: 'html', html };
  }

  /**
   * POST /billing/razorpay-checkout/callback — Razorpay posts the form here after the hosted page
   * (redirect: true). Success: verify signature, activate, then send the browser back to the app.
   */
  async handleCheckoutCallback(body: Record<string, unknown>): Promise<HostedPage> {
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const orderId = str(body.razorpay_order_id);
    const paymentId = str(body.razorpay_payment_id);
    const signature = str(body.razorpay_signature);

    if (orderId && paymentId && signature) {
      const order = await this.orders.findOne({ orderId }).lean().exec();
      if (!order?.returnUrl) {
        return this.messagePage('Order not found', 'Contact support with payment id ' + paymentId + '.');
      }
      if (!this.paymentSignatureValid(orderId, paymentId, signature)) {
        this.logger.warn(`Razorpay callback signature mismatch order=${orderId}`);
        return this.returnPage(order.returnUrl, { razorpay: 'failed', order: orderId, reason: 'signature' }, 'Payment not verified', 'The plan was not activated. Return to the app.');
      }
      try {
        await this.activate(orderId, paymentId);
      } catch (error) {
        this.logger.warn(`Razorpay callback activation failed order=${orderId}: ${error instanceof Error ? error.message : String(error)}`);
        return this.returnPage(order.returnUrl, { razorpay: 'failed', order: orderId, reason: 'activation' }, 'Payment received', 'We could not activate the plan yet. Return to the app; support can see payment id ' + paymentId + '.');
      }
      return this.returnPage(order.returnUrl, { razorpay: 'success', order: orderId }, 'Payment successful', 'Your plan is active. Returning to the app…');
    }

    // Failure: Razorpay posts error[code], error[description], error[metadata] = '{"order_id":…}'.
    const error = (body.error && typeof body.error === 'object' ? body.error : {}) as Record<string, unknown>;
    const description = str(error.description) || str(body['error[description]']) || 'Payment failed.';
    const metadataRaw = str(error.metadata) || str(body['error[metadata]']);
    let failedOrderId = '';
    try {
      failedOrderId = str((JSON.parse(metadataRaw || '{}') as { order_id?: unknown }).order_id);
    } catch {
      failedOrderId = '';
    }
    const order = failedOrderId ? await this.orders.findOne({ orderId: failedOrderId }).lean().exec() : null;
    if (!order?.returnUrl) {
      return this.messagePage('Payment failed', `${description} Go back to the app and try again.`);
    }
    return this.returnPage(order.returnUrl, { razorpay: 'failed', order: failedOrderId, reason: description.slice(0, 120) }, 'Payment failed', description);
  }

  /** POST /billing/webhook/razorpay — signature is HMAC-SHA256(raw body, RAZORPAY_WEBHOOK_SECRET). */
  async handleWebhook(raw: string, signature?: string) {
    const secret = this.config.get<string>('RAZORPAY_WEBHOOK_SECRET')?.trim();
    if (!secret) {
      return { handled: false, gateway: 'razorpay' as const, message: 'RAZORPAY_WEBHOOK_SECRET is not set.' };
    }
    if (!raw || !signature) {
      throw new BadRequestException('Webhook body and signature are required.');
    }
    const expected = createHmac('sha256', secret).update(raw, 'utf8').digest('hex');
    if (!this.safeEqual(expected, signature)) {
      throw new BadRequestException('Invalid Razorpay signature.');
    }
    let event: {
      event?: string;
      payload?: {
        payment?: { entity?: { id?: string; order_id?: string } };
        order?: { entity?: { id?: string } };
      };
    };
    try {
      event = JSON.parse(raw) as typeof event;
    } catch {
      throw new BadRequestException('Webhook body is not JSON.');
    }
    const type = event.event ?? '';
    if (type !== 'order.paid' && type !== 'payment.captured') {
      return { handled: false, gateway: 'razorpay' as const, type };
    }
    const payment = event.payload?.payment?.entity;
    const orderId = event.payload?.order?.entity?.id ?? payment?.order_id;
    const paymentId = payment?.id;
    if (!orderId || !paymentId) {
      return { handled: false, gateway: 'razorpay' as const, type };
    }
    const known = await this.orders.exists({ orderId }).exec();
    if (!known) {
      return { handled: false, gateway: 'razorpay' as const, type, message: 'Unknown order.' };
    }
    await this.activate(orderId, paymentId);
    return { handled: true, gateway: 'razorpay' as const, type };
  }

  /**
   * created → paid is one conditional update, so verify + webhook (or two verifies) activate once.
   * If activation fails, the order goes back to created so a retry can activate it.
   */
  private async activate(orderId: string, paymentId: string) {
    const row = await this.orders
      .findOneAndUpdate(
        { orderId, status: 'created' },
        { $set: { status: 'paid', paymentId, paidAt: new Date() } },
        { returnDocument: 'after' },
      )
      .exec();
    if (!row) {
      const existing = await this.orders.findOne({ orderId }).lean().exec();
      return existing ? this.billing.getSubscription(String(existing.userId)) : undefined;
    }
    const userId = String(row.userId);
    let subscription: unknown;
    try {
      subscription = row.kind === 'addon'
        ? await this.billing.grantAddon(userId, row.planId, { source: 'payment' })
        : await this.billing.selectPlan(userId, row.planId);
    } catch (error) {
      await this.orders
        .updateOne({ _id: row._id, status: 'paid' }, { $set: { status: 'created' }, $unset: { paymentId: 1, paidAt: 1 } })
        .exec();
      throw error;
    }
    this.logger.log(`Razorpay payment activated user=${userId} plan=${row.planId} order=${orderId}`);
    // The plan is already active; an invoice failure must not undo that.
    try {
      const sub = subscription as { currentPeriodEnd?: Date; addons?: Array<{ planId: string; currentPeriodEnd?: Date }> };
      const end = row.kind === 'addon'
        ? sub.addons?.find((a) => a.planId === row.planId)?.currentPeriodEnd
        : sub.currentPeriodEnd;
      await this.invoices.issue({
        userId,
        customerName: row.userEmail,
        customerEmail: row.userEmail,
        kind: row.kind ?? 'plan',
        planId: row.planId,
        periodStart: row.paidAt ?? new Date(),
        periodEnd: end ?? undefined,
        amountInr: row.amountInr,
        method: 'razorpay',
        source: 'payment',
        sourceKey: `razorpay:${orderId}`,
        utr: paymentId,
        issuedAt: row.paidAt ?? new Date(),
        tax: row.tax ? (JSON.parse(JSON.stringify(row.tax)) as never) : undefined,
      });
    } catch (error) {
      this.logger.warn(`Invoice for Razorpay order ${orderId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return subscription;
  }

  private async razorpayPost<T>(path: string, body: unknown): Promise<T> {
    const auth = Buffer.from(`${this.keyId()}:${this.keySecret()}`).toString('base64');
    let response: Response;
    try {
      response = await fetch(`${RAZORPAY_API}${path}`, {
        method: 'POST',
        headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      this.logger.warn(`Razorpay request failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new InternalServerErrorException('Could not reach Razorpay.');
    }
    const payload = (await response.json().catch(() => ({}))) as T & { error?: { description?: string } };
    if (response.status === 401) {
      // Server key problem, not the customer's session: a 401 here would sign the customer out on the web.
      this.logger.error('Razorpay rejected the API keys (401). Check RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET.');
      throw new InternalServerErrorException('Razorpay authentication failed. Contact support.');
    }
    if (!response.ok) {
      this.logger.warn(`Razorpay ${path} failed ${response.status}: ${payload.error?.description ?? ''}`);
      throw new InternalServerErrorException(payload.error?.description ?? 'Razorpay order creation failed.');
    }
    return payload;
  }

  private async requirePlan(planId: PlanId): Promise<BillingPlan> {
    const [plans, addons] = await Promise.all([this.billing.listPlans(), this.billing.listAddons()]);
    const plan = [...plans, ...addons].find((p) => p.id === planId);
    if (!plan) throw new BadRequestException('Unknown plan.');
    return plan;
  }

  private paymentSignatureValid(orderId: string, paymentId: string, signature: string): boolean {
    const expected = createHmac('sha256', this.keySecret()).update(`${orderId}|${paymentId}`, 'utf8').digest('hex');
    return this.safeEqual(expected, signature);
  }

  private pageToken(orderId: string): string {
    return createHmac('sha256', this.keySecret()).update(`page:${orderId}`, 'utf8').digest('hex').slice(0, 32);
  }

  private withQuery(url: string, params: Record<string, string>): string {
    const query = new URLSearchParams(params).toString();
    return `${url}${url.includes('?') ? '&' : '?'}${query}`;
  }

  /** Sends the in-app browser back to the app (auto + a button, since some browsers need a tap). */
  private returnPage(returnUrl: string, params: Record<string, string>, title: string, message: string): HostedPage {
    const target = this.withQuery(returnUrl, params);
    return {
      kind: 'html',
      html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${this.escape(title)}</title>${this.pageStyle()}</head>
<body><main><h1>${this.escape(title)}</h1><p>${this.escape(message)}</p>
<a class="button" href="${this.escape(target)}">Return to app</a></main>
<script>setTimeout(function () { window.location.href = ${this.jsonForScript(target)}; }, 300);</script>
</body></html>`,
    };
  }

  private messagePage(title: string, message: string): HostedPage {
    return {
      kind: 'html',
      html: `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${this.escape(title)}</title>${this.pageStyle()}</head>
<body><main><h1>${this.escape(title)}</h1><p>${this.escape(message)}</p></main></body></html>`,
    };
  }

  private pageStyle(): string {
    return `<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#101413;color:#e8eeec;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{width:100%;max-width:380px;padding:28px 22px;text-align:center}
h1{font-size:22px;margin:0 0 8px}.amount{font-size:30px;font-weight:700;margin:4px 0 14px}
p{color:#b6c2bf;line-height:1.5}
button,.button{display:block;width:100%;box-sizing:border-box;margin-top:18px;padding:14px;border:0;border-radius:10px;background:#2563eb;color:#fff;font-size:16px;font-weight:600;text-decoration:none}
.secondary{display:block;margin-top:16px;color:#9fb3ad;font-size:14px}
</style>`;
  }

  private escape(value: string): string {
    return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
  }

  /** JSON safe to embed inside a <script> block. */
  private jsonForScript(value: unknown): string {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  }

  private safeEqual(expected: string, actual: string): boolean {
    const a = Buffer.from(expected);
    const b = Buffer.from(actual);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private keyId() {
    return this.config.get<string>('RAZORPAY_KEY_ID')?.trim() || '';
  }

  private keySecret() {
    return this.config.get<string>('RAZORPAY_KEY_SECRET')?.trim() || '';
  }
}
