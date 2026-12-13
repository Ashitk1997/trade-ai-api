import { BadRequestException, Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { InvoiceService } from './invoice.service';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { SubmitManualPaymentDto } from './dto/submit-manual-payment.dto';
import { BillingService } from './billing.service';
import { ManualPaymentService } from './manual-payment.service';
import { PaymentGatewayService } from './payment-gateway.service';
import { StripePortalService } from './stripe-portal.service';
import { PLAN_ID_PATTERN } from './plan-features';
import { SubscriptionPlanId } from './subscription.schema';

@Controller('billing')
@UseGuards(AuthGuard)
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly stripePortal: StripePortalService,
    private readonly manualPayment: ManualPaymentService,
    private readonly paymentGateway: PaymentGatewayService,
    private readonly invoices: InvoiceService,
  ) {}

  /** The signed-in customer's invoices / payment receipts, newest first. */
  @Get('invoices')
  myInvoices(@Req() request: AuthenticatedRequest) {
    return this.invoices.listMine(request.user.id);
  }

  /** One invoice: the customer's own, or any invoice for the owner (super admin). */
  @Get('invoices/:invoiceId')
  invoice(@Req() request: AuthenticatedRequest, @Param('invoiceId') invoiceId: string) {
    return this.invoices.getForViewer(request.user, invoiceId);
  }

  @Get('payment-mode')
  paymentMode() {
    return this.paymentGateway.getPublicConfig();
  }

  @Post('gateway/checkout')
  gatewayCheckout(
    @Req() request: AuthenticatedRequest,
    @Body() body: { planId?: SubscriptionPlanId },
  ) {
    const planId = body.planId ?? 'pro';
    if (!['starter', 'pro', 'nexus'].includes(planId)) {
      throw new BadRequestException('Invalid planId.');
    }
    return this.paymentGateway.checkout(request.user.id, request.user.email, planId);
  }

  @Get('manual-payment/quote')
  manualQuote(
    @Req() request: AuthenticatedRequest,
    @Query('planId') planId: string = 'pro',
  ) {
    if (!PLAN_ID_PATTERN.test(planId)) {
      throw new BadRequestException('Invalid planId.');
    }
    return this.manualPayment.quotePlan(request.user.id, planId);
  }

  @Post('manual-payment/submit')
  manualSubmit(@Req() request: AuthenticatedRequest, @Body() body: SubmitManualPaymentDto) {
    return this.manualPayment.submit(request.user.id, request.user.email, body);
  }

  @Get('manual-payment/mine')
  manualMine(@Req() request: AuthenticatedRequest) {
    return this.manualPayment.listMine(request.user.id);
  }

  @Get('plans')
  async plans() {
    return this.billing.listPlans();
  }

  /** Add-ons customers can buy on top of their plan (e.g. Telegram auto-trade). */
  @Get('addons')
  addons() {
    return this.billing.listAddons();
  }

  @Get('subscription')
  subscription(@Req() request: AuthenticatedRequest) {
    return this.billing.getSubscription(request.user.id);
  }

  @Get('usage')
  usage(@Req() request: AuthenticatedRequest) {
    return this.billing.usage(request.user.id);
  }

  @Post('subscription')
  selectPlan(
    @Req() request: AuthenticatedRequest,
    @Body() body: { planId?: SubscriptionPlanId },
  ) {
    const planId = body.planId ?? 'starter';
    if (!['starter', 'pro', 'nexus'].includes(planId)) {
      return this.billing.getSubscription(request.user.id);
    }
    if (this.paymentGateway.requiresManualFlowForPaidPlans()) {
      throw new BadRequestException('Use manual UPI payment and owner approval for paid plans.');
    }
    if (this.paymentGateway.resolveActiveGateway() === 'catalog') {
      return this.billing.selectPlan(request.user.id, planId);
    }
    throw new BadRequestException('Use POST /billing/gateway/checkout for paid plans.');
  }

  @Post('checkout')
  checkout(
    @Req() request: AuthenticatedRequest,
    @Body() body: { planId?: SubscriptionPlanId },
  ) {
    const planId = body.planId ?? 'pro';
    if (!['starter', 'pro', 'nexus'].includes(planId)) {
      throw new BadRequestException('Invalid planId.');
    }
    return this.paymentGateway.checkout(request.user.id, request.user.email, planId);
  }

  @Post('portal')
  portal(@Req() request: AuthenticatedRequest) {
    return this.stripePortal.createPortalSession(request.user.id);
  }
}