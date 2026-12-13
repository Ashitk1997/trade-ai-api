import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BillingService } from './billing.service';
import { SubscriptionPlanId } from './subscription.schema';

@Injectable()
export class StripeWebhookService {
  private readonly logger = new Logger(StripeWebhookService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly billing: BillingService,
  ) {}

  verifySignature(payload: string, signatureHeader: string | undefined): boolean {
    const secret = this.config.get<string>('STRIPE_WEBHOOK_SECRET')?.trim();
    if (!secret || !signatureHeader) return false;
    const parts = Object.fromEntries(
      signatureHeader.split(',').map((piece) => {
        const idx = piece.indexOf('=');
        if (idx < 0) return [piece, ''];
        return [piece.slice(0, idx), piece.slice(idx + 1)];
      }),
    );
    const timestamp = parts.t;
    const signature = parts.v1;
    if (!timestamp || !signature) return false;
    const signed = `${timestamp}.${payload}`;
    const expected = createHmac('sha256', secret).update(signed, 'utf8').digest('hex');
    try {
      return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    } catch {
      return false;
    }
  }

  async handleEvent(raw: string): Promise<{ handled: boolean; type?: string }> {
    let event: { type?: string; data?: { object?: Record<string, unknown> } };
    try {
      event = JSON.parse(raw) as typeof event;
    } catch {
      return { handled: false };
    }
    const type = event.type ?? '';
    if (type === 'checkout.session.completed') {
      const session = event.data?.object ?? {};
      const meta = (session.metadata ?? {}) as Record<string, string>;
      const userId = meta.userId;
      const planId = meta.planId as SubscriptionPlanId | undefined;
      if (userId && planId && ['starter', 'pro', 'nexus'].includes(planId)) {
        await this.billing.selectPlan(userId, planId);
        const customer = typeof session.customer === 'string' ? session.customer : undefined;
        if (customer) {
          await this.billing.saveStripeCustomerId(userId, customer);
        }
        this.logger.log(`Stripe checkout completed user=${userId} plan=${planId}`);
      }
      return { handled: true, type };
    }
    if (type === 'customer.subscription.deleted' || type === 'customer.subscription.updated') {
      const sub = event.data?.object ?? {};
      const meta = (sub.metadata ?? {}) as Record<string, string>;
      let userId = meta.userId;
      const customer = typeof sub.customer === 'string' ? sub.customer : undefined;
      if (!userId && customer) {
        userId = (await this.billing.findUserIdByStripeCustomer(customer)) ?? '';
      }
      const status = String(sub.status ?? '');
      if (userId) {
        if (type === 'customer.subscription.deleted' || status === 'canceled' || status === 'unpaid') {
          await this.billing.selectPlan(userId, 'starter');
          this.logger.log(`Stripe subscription downgraded user=${userId} event=${type}`);
        }
      }
      return { handled: true, type };
    }
    return { handled: false, type };
  }
}