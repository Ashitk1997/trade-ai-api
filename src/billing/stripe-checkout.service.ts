import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SubscriptionPlanId } from './subscription.schema';
import { BillingService } from './billing.service';

type CheckoutResult = {
  mode: 'stripe' | 'catalog';
  url?: string;
  sessionId?: string;
  message?: string;
};

@Injectable()
export class StripeCheckoutService {
  private readonly logger = new Logger(StripeCheckoutService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly billing: BillingService,
  ) {}

  private priceIdForPlan(planId: SubscriptionPlanId): string | undefined {
    if (planId === 'starter') return this.config.get<string>('STRIPE_PRICE_STARTER')?.trim() || undefined;
    if (planId === 'pro') return this.config.get<string>('STRIPE_PRICE_PRO')?.trim() || undefined;
    if (planId === 'nexus') return this.config.get<string>('STRIPE_PRICE_NEXUS')?.trim() || undefined;
    return undefined;
  }

  async createCheckoutSession(userId: string, email: string, planId: SubscriptionPlanId): Promise<CheckoutResult> {
    const secret = this.config.get<string>('STRIPE_SECRET_KEY')?.trim();
    if (!secret) {
      await this.billing.selectPlan(userId, planId);
      return {
        mode: 'catalog',
        message: 'Stripe is not configured — plan updated in catalog mode (no charge).',
      };
    }

    const priceId = this.priceIdForPlan(planId);
    if (!priceId) {
      throw new BadRequestException(
        `Missing Stripe price id for plan ${planId}. Set STRIPE_PRICE_STARTER / STRIPE_PRICE_PRO / STRIPE_PRICE_NEXUS.`,
      );
    }

    const webOrigin = this.config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000';
    const body = new URLSearchParams({
      mode: 'subscription',
      success_url: `${webOrigin}/billing?checkout=success`,
      cancel_url: `${webOrigin}/billing?checkout=cancel`,
      'line_items[0][price]': priceId,
      'line_items[0][quantity]': '1',
      'metadata[userId]': userId,
      'metadata[planId]': planId,
      customer_email: email,
    });

    let response: Response;
    try {
      response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      });
    } catch (error) {
      this.logger.warn(`Stripe request failed: ${error instanceof Error ? error.message : error}`);
      throw new ServiceUnavailableException('Could not reach Stripe.');
    }

    const payload = (await response.json()) as { url?: string; id?: string; error?: { message?: string } };
    if (!response.ok) {
      throw new BadRequestException(payload.error?.message ?? 'Stripe checkout failed.');
    }
    return { mode: 'stripe', url: payload.url, sessionId: payload.id };
  }
}