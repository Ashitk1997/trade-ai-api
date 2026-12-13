import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BillingService } from './billing.service';

@Injectable()
export class StripePortalService {
  constructor(
    private readonly config: ConfigService,
    private readonly billing: BillingService,
  ) {}

  async createPortalSession(userId: string) {
    const secret = this.config.get<string>('STRIPE_SECRET_KEY')?.trim();
    if (!secret) {
      throw new BadRequestException('Stripe is not configured on the API.');
    }
    const customerId = await this.billing.getStripeCustomerId(userId);
    if (!customerId) {
      throw new BadRequestException('Complete a Stripe checkout first to manage billing.');
    }
    const returnUrl = `${this.config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000'}/billing`;
    const body = new URLSearchParams({
      customer: customerId,
      return_url: returnUrl,
    });
    let response: Response;
    try {
      response = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secret}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      });
    } catch {
      throw new ServiceUnavailableException('Could not reach Stripe.');
    }
    const payload = (await response.json()) as { url?: string; error?: { message?: string } };
    if (!response.ok) {
      throw new BadRequestException(payload.error?.message ?? 'Stripe portal failed.');
    }
    return { url: payload.url };
  }
}