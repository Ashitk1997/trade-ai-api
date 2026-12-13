import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AutoTradeSession, AutoTradeSessionSchema } from '../auto-trade/auto-trade.schema';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { StrategyAssignment, StrategyAssignmentSchema } from '../strategies/strategy-assignment.schema';
import { BillingController } from './billing.controller';
import { BillingWebhookController } from './billing-webhook.controller';
import { RazorpayCheckoutController } from './razorpay-checkout.controller';
import { PublicBillingController } from './public-billing.controller';
import { BillingService } from './billing.service';
import { StripeCheckoutService } from './stripe-checkout.service';
import { StripePortalService } from './stripe-portal.service';
import { StripeWebhookService } from './stripe-webhook.service';
import { ManualPaymentService } from './manual-payment.service';
import { PaymentGatewayService } from './payment-gateway.service';
import { RazorpayGatewayService } from './gateways/razorpay-gateway.service';
import { CashfreeGatewayService } from './gateways/cashfree-gateway.service';
import { PayuGatewayService } from './gateways/payu-gateway.service';
import { PaymentRequest, PaymentRequestSchema } from './payment-request.schema';
import { RazorpayOrder, RazorpayOrderSchema } from './razorpay-order.schema';
import { BillingPlanRecord, BillingPlanSchema } from './billing-plan.schema';
import { BillingPlanService } from './billing-plan.service';
import { Subscription, SubscriptionSchema } from './subscription.schema';
import { InvoiceService } from './invoice.service';
import {
  Invoice,
  InvoiceCounter,
  InvoiceCounterSchema,
  InvoiceSchema,
  InvoiceSettings,
  InvoiceSettingsSchema,
} from './invoice.schema';
import { User, UserSchema } from '../users/user.schema';

@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: StrategyAssignment.name, schema: StrategyAssignmentSchema },
      { name: AutoTradeSession.name, schema: AutoTradeSessionSchema },
      { name: PaymentRequest.name, schema: PaymentRequestSchema },
      { name: RazorpayOrder.name, schema: RazorpayOrderSchema },
      { name: BillingPlanRecord.name, schema: BillingPlanSchema },
      { name: User.name, schema: UserSchema },
      { name: Invoice.name, schema: InvoiceSchema },
      { name: InvoiceCounter.name, schema: InvoiceCounterSchema },
      { name: InvoiceSettings.name, schema: InvoiceSettingsSchema },
    ]),
  ],
  controllers: [BillingController, BillingWebhookController, RazorpayCheckoutController, PublicBillingController],
  providers: [
    BillingPlanService,
    BillingService,
    ManualPaymentService,
    PaymentGatewayService,
    RazorpayGatewayService,
    CashfreeGatewayService,
    PayuGatewayService,
    StripeCheckoutService,
    StripePortalService,
    StripeWebhookService,
    InvoiceService,
  ],
  exports: [BillingService, BillingPlanService, ManualPaymentService, PaymentGatewayService, InvoiceService],
})
export class BillingModule {}