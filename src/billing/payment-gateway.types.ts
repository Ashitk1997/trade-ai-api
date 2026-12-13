export const PAYMENT_GATEWAY_IDS = [
  'manual',
  'stripe',
  'razorpay',
  'cashfree',
  'payu',
  'catalog',
] as const;

export type PaymentGatewayId = (typeof PAYMENT_GATEWAY_IDS)[number];

export type GatewayIntegrationStatus = 'live' | 'manual_review' | 'keys_ready' | 'not_configured';

export type GatewayOption = {
  id: PaymentGatewayId;
  label: string;
  region: string;
  configured: boolean;
  active: boolean;
  integrationStatus: GatewayIntegrationStatus;
  description: string;
};

export type GatewayCheckoutResult = {
  gateway: PaymentGatewayId;
  status: 'redirect' | 'catalog' | 'manual_required' | 'pending_integration' | 'razorpay_order' | 'error';
  url?: string;
  sessionId?: string;
  orderId?: string;
  message?: string;
  setupHints?: string[];
  /** status razorpay_order: what the browser passes to the Razorpay Checkout modal (key id is public). */
  razorpay?: {
    order_id: string;
    amount: number;
    currency: string;
    key_id: string;
    planId: string;
    planName: string;
    kind: 'plan' | 'addon';
    amountInr: number;
    priceInr: number;
    tax: unknown;
    email: string;
  };
};

export function isPaymentGatewayId(value: string): value is PaymentGatewayId {
  return (PAYMENT_GATEWAY_IDS as readonly string[]).includes(value);
}