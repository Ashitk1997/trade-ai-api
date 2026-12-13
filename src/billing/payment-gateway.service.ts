import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BillingService } from './billing.service';
import { ManualPaymentService } from './manual-payment.service';
import { InvoiceService } from './invoice.service';
import { StripeCheckoutService } from './stripe-checkout.service';
import { CashfreeGatewayService } from './gateways/cashfree-gateway.service';
import { PayuGatewayService } from './gateways/payu-gateway.service';
import { RazorpayGatewayService } from './gateways/razorpay-gateway.service';
import {
  GatewayCheckoutResult,
  GatewayIntegrationStatus,
  GatewayOption,
  PaymentGatewayId,
  isPaymentGatewayId,
} from './payment-gateway.types';
import { PlanId, SubscriptionPlanId, isLegacyPlanId } from './subscription.schema';
import type { GstBuyer } from './invoice.service';

const GATEWAY_META: Record<
  PaymentGatewayId,
  { label: string; region: string; description: string; integrationStatus: GatewayIntegrationStatus }
> = {
  manual: {
    label: 'Manual UPI (owner review)',
    region: 'IN',
    description: 'QR + UTR + screenshot, super admin approves.',
    integrationStatus: 'live',
  },
  stripe: {
    label: 'Stripe',
    region: 'Global',
    description: 'Card checkout + customer portal.',
    integrationStatus: 'live',
  },
  razorpay: {
    label: 'Razorpay',
    region: 'IN',
    description: 'UPI, cards, netbanking — Standard Checkout modal, signature-verified.',
    integrationStatus: 'live',
  },
  cashfree: {
    label: 'Cashfree',
    region: 'IN',
    description: 'Payment gateway — optional; configure now, enable later.',
    integrationStatus: 'keys_ready',
  },
  payu: {
    label: 'PayU',
    region: 'IN',
    description: 'Hosted payment — optional; configure now, enable later.',
    integrationStatus: 'keys_ready',
  },
  catalog: {
    label: 'Catalog (dev)',
    region: 'Dev',
    description: 'Instant plan switch without payment.',
    integrationStatus: 'live',
  },
};

@Injectable()
export class PaymentGatewayService {
  constructor(
    private readonly config: ConfigService,
    private readonly billing: BillingService,
    private readonly manualPayment: ManualPaymentService,
    private readonly stripeCheckout: StripeCheckoutService,
    private readonly razorpay: RazorpayGatewayService,
    private readonly cashfree: CashfreeGatewayService,
    private readonly payu: PayuGatewayService,
    private readonly invoices: InvoiceService,
  ) {}

  resolveActiveGateway(): PaymentGatewayId {
    const explicit = this.config.get<string>('BILLING_MODE')?.trim().toLowerCase();
    if (explicit && isPaymentGatewayId(explicit)) {
      return explicit;
    }
    if (this.config.get<string>('STRIPE_SECRET_KEY')?.trim()) {
      return 'stripe';
    }
    return 'manual';
  }

  listGateways(): GatewayOption[] {
    const active = this.resolveActiveGateway();
    return (Object.keys(GATEWAY_META) as PaymentGatewayId[]).map((id) => ({
      id,
      label: GATEWAY_META[id].label,
      region: GATEWAY_META[id].region,
      description: GATEWAY_META[id].description,
      integrationStatus: this.gatewayIntegrationStatus(id),
      configured: this.isGatewayConfigured(id),
      active: id === active,
    }));
  }

  async getPublicConfig() {
    const activeGateway = this.resolveActiveGateway();
    const manual = this.manualPayment.getManualConfigPayload();
    return {
      activeGateway,
      gst: await this.invoices.getPublicGst(),
      mode: activeGateway,
      gateways: this.listGateways(),
      manual,
      note:
        activeGateway === 'manual'
          ? manual.note
          : `Active gateway: ${GATEWAY_META[activeGateway].label}. Change via BILLING_MODE in API .env.`,
    };
  }

  requiresManualFlowForPaidPlans(): boolean {
    return this.resolveActiveGateway() === 'manual';
  }

  /** Razorpay sells every priced plan and add-on in the catalog; the other gateways only the original three. */
  async checkout(userId: string, email: string, planId: PlanId, buyer: GstBuyer = {}): Promise<GatewayCheckoutResult> {
    const gateway = this.resolveActiveGateway();
    if (gateway === 'razorpay') {
      return this.razorpay.createCheckout(userId, email, planId, buyer);
    }
    if (!isLegacyPlanId(planId)) {
      throw new BadRequestException('Invalid planId.');
    }
    if (gateway === 'manual' && (planId === 'starter' || planId === 'pro' || planId === 'nexus')) {
      return {
        gateway: 'manual',
        status: 'manual_required',
        message: 'Use UPI QR flow and owner approval on Billing.',
      };
    }
    if (gateway === 'catalog') {
      await this.billing.selectPlan(userId, planId);
      return { gateway: 'catalog', status: 'catalog', message: 'Plan updated (catalog mode).' };
    }
    if (gateway === 'stripe') {
      const stripe = await this.stripeCheckout.createCheckoutSession(userId, email, planId);
      if (stripe.mode === 'stripe' && stripe.url) {
        return { gateway: 'stripe', status: 'redirect', url: stripe.url, sessionId: stripe.sessionId };
      }
      return {
        gateway: 'stripe',
        status: 'catalog',
        message: stripe.message ?? 'Plan updated (catalog fallback).',
      };
    }
    if (gateway === 'cashfree') {
      return this.cashfree.createCheckout(userId, email, planId);
    }
    if (gateway === 'payu') {
      return this.payu.createCheckout(userId, email, planId);
    }
    throw new BadRequestException('Unknown billing gateway.');
  }

  private isGatewayConfigured(id: PaymentGatewayId): boolean {
    switch (id) {
      case 'manual':
        return Boolean(this.config.get<string>('MANUAL_PAYMENT_UPI_ID')?.trim());
      case 'stripe':
        return Boolean(this.config.get<string>('STRIPE_SECRET_KEY')?.trim());
      case 'razorpay':
        return this.razorpay.isConfigured();
      case 'cashfree':
        return this.cashfree.isConfigured();
      case 'payu':
        return this.payu.isConfigured();
      case 'catalog':
        return true;
      default:
        return false;
    }
  }

  private gatewayIntegrationStatus(id: PaymentGatewayId): GatewayIntegrationStatus {
    const meta = GATEWAY_META[id].integrationStatus;
    if (meta === 'keys_ready' && this.isGatewayConfigured(id)) {
      return 'keys_ready';
    }
    if (meta === 'keys_ready' && !this.isGatewayConfigured(id)) {
      return 'not_configured';
    }
    return meta;
  }
}