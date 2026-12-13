import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SubscriptionPlanId } from '../subscription.schema';
import type { GatewayCheckoutResult } from '../payment-gateway.types';

@Injectable()
export class RazorpayGatewayService {
  private readonly logger = new Logger(RazorpayGatewayService.name);

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('RAZORPAY_KEY_ID')?.trim() &&
        this.config.get<string>('RAZORPAY_KEY_SECRET')?.trim(),
    );
  }

  setupHints(): string[] {
    return [
      'Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in trade-ai-api/.env',
      'Set RAZORPAY_WEBHOOK_SECRET for POST /billing/webhook/razorpay',
      'Set BILLING_MODE=razorpay when ready to go live',
    ];
  }

  async createCheckout(
    _userId: string,
    _email: string,
    planId: SubscriptionPlanId,
  ): Promise<GatewayCheckoutResult> {
    if (planId === 'starter') {
      return { gateway: 'razorpay', status: 'catalog', message: 'Starter is free.' };
    }
    if (!this.isConfigured()) {
      throw new BadRequestException('Razorpay is not configured. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.');
    }
    this.logger.log(`Razorpay checkout placeholder user plan=${planId}`);
    return {
      gateway: 'razorpay',
      status: 'pending_integration',
      message:
        'Razorpay keys detected. Full checkout + webhook capture will ship in the next gateway integration pass.',
      setupHints: this.setupHints(),
    };
  }

  handleWebhook(_raw: string, _signature?: string) {
    return { handled: false, gateway: 'razorpay' as const, message: 'Webhook handler not wired yet.' };
  }
}