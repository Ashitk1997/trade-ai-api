import { BadRequestException, Controller, Headers, Post, Req } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Request } from 'express';
import { StripeWebhookService } from './stripe-webhook.service';
import { RazorpayGatewayService } from './gateways/razorpay-gateway.service';
import { CashfreeGatewayService } from './gateways/cashfree-gateway.service';
import { PayuGatewayService } from './gateways/payu-gateway.service';

type RawBodyRequest = Request & { rawBody?: Buffer };

@Controller('billing/webhook')
export class BillingWebhookController {
  constructor(
    private readonly webhooks: StripeWebhookService,
    private readonly razorpay: RazorpayGatewayService,
    private readonly cashfree: CashfreeGatewayService,
    private readonly payu: PayuGatewayService,
  ) {}

  @SkipThrottle()
  @Post('stripe')
  async stripe(
    @Req() request: RawBodyRequest,
    @Headers('stripe-signature') signature?: string,
  ) {
    const raw = request.rawBody?.toString('utf8') ?? (typeof request.body === 'string' ? request.body : '');
    if (!raw) {
      throw new BadRequestException('Webhook body is required.');
    }
    if (!this.webhooks.verifySignature(raw, signature)) {
      throw new BadRequestException('Invalid Stripe signature.');
    }
    return this.webhooks.handleEvent(raw);
  }

  @SkipThrottle()
  @Post('razorpay')
  razorpayWebhook(@Req() request: RawBodyRequest, @Headers('x-razorpay-signature') signature?: string) {
    const raw = this.readRawBody(request);
    return this.razorpay.handleWebhook(raw, signature);
  }

  @SkipThrottle()
  @Post('cashfree')
  cashfreeWebhook(@Req() request: RawBodyRequest, @Headers('x-cf-signature') signature?: string) {
    const raw = this.readRawBody(request);
    return this.cashfree.handleWebhook(raw, signature);
  }

  @SkipThrottle()
  @Post('payu')
  payuWebhook(@Req() request: RawBodyRequest) {
    const raw = this.readRawBody(request);
    return this.payu.handleWebhook(raw);
  }

  private readRawBody(request: RawBodyRequest): string {
    return request.rawBody?.toString('utf8') ?? (typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? {}));
  }
}