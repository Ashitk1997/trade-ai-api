import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SubscriptionPlanId } from '../subscription.schema';
import type { GatewayCheckoutResult } from '../payment-gateway.types';

@Injectable()
export class CashfreeGatewayService {
  private readonly logger = new Logger(CashfreeGatewayService.name);

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('CASHFREE_APP_ID')?.trim() &&
        this.config.get<string>('CASHFREE_SECRET_KEY')?.trim(),
    );
  }

  setupHints(): string[] {
    return [
      'Set CASHFREE_APP_ID and CASHFREE_SECRET_KEY',
      'Optional: CASHFREE_ENV=sandbox|production',
      'Webhook: POST /billing/webhook/cashfree',
      'Set BILLING_MODE=cashfree when live',
    ];
  }

  async createCheckout(
    _userId: string,
    _email: string,
    planId: SubscriptionPlanId,
  ): Promise<GatewayCheckoutResult> {
    if (planId === 'starter') {
      return { gateway: 'cashfree', status: 'catalog', message: 'Starter is free.' };
    }
    if (!this.isConfigured()) {
      throw new BadRequestException('Cashfree is not configured. Add CASHFREE_APP_ID and CASHFREE_SECRET_KEY.');
    }
    this.logger.log(`Cashfree checkout placeholder plan=${planId}`);
    return {
      gateway: 'cashfree',
      status: 'pending_integration',
      message: 'Cashfree keys detected. Payment session API will be enabled in a follow-up release.',
      setupHints: this.setupHints(),
    };
  }

  handleWebhook(_raw: string, _signature?: string) {
    return { handled: false, gateway: 'cashfree' as const, message: 'Webhook handler not wired yet.' };
  }
}