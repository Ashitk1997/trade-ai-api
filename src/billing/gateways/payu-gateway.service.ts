import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SubscriptionPlanId } from '../subscription.schema';
import type { GatewayCheckoutResult } from '../payment-gateway.types';

@Injectable()
export class PayuGatewayService {
  private readonly logger = new Logger(PayuGatewayService.name);

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('PAYU_MERCHANT_KEY')?.trim() &&
        this.config.get<string>('PAYU_MERCHANT_SALT')?.trim(),
    );
  }

  setupHints(): string[] {
    return [
      'Set PAYU_MERCHANT_KEY and PAYU_MERCHANT_SALT',
      'Optional: PAYU_ENV=test|live',
      'Webhook: POST /billing/webhook/payu',
      'Set BILLING_MODE=payu when live',
    ];
  }

  async createCheckout(
    _userId: string,
    _email: string,
    planId: SubscriptionPlanId,
  ): Promise<GatewayCheckoutResult> {
    if (planId === 'starter') {
      return { gateway: 'payu', status: 'catalog', message: 'Starter is free.' };
    }
    if (!this.isConfigured()) {
      throw new BadRequestException('PayU is not configured. Add PAYU_MERCHANT_KEY and PAYU_MERCHANT_SALT.');
    }
    this.logger.log(`PayU checkout placeholder plan=${planId}`);
    return {
      gateway: 'payu',
      status: 'pending_integration',
      message: 'PayU keys detected. Hosted pay + hash verify will be added in the gateway integration pass.',
      setupHints: this.setupHints(),
    };
  }

  handleWebhook(_raw: string, _signature?: string) {
    return { handled: false, gateway: 'payu' as const, message: 'Webhook handler not wired yet.' };
  }
}