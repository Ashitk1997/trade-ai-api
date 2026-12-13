jest.mock('@nestjs/common', () => {
  class HttpError extends Error {}
  return {
    Injectable: () => (target: Function) => target,
    Logger: class Logger { log() {} warn() {} error() {} },
    BadRequestException: HttpError,
    NotFoundException: HttpError,
    InternalServerErrorException: HttpError,
  };
});
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
}));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));
jest.mock('../billing.service', () => ({ BillingService: class BillingService {} }));
jest.mock('../invoice.service', () => ({ InvoiceService: class InvoiceService {} }));

import { createHmac } from 'node:crypto';
import { Types } from 'mongoose';
import { RazorpayGatewayService } from './razorpay-gateway.service';

const SECRET = 'test_key_secret';
const USER_ID = new Types.ObjectId().toHexString();

function makeService(orderRow: Record<string, unknown> | null) {
  const config = {
    get: (key: string) =>
      ({ RAZORPAY_KEY_ID: 'rzp_test_id', RAZORPAY_KEY_SECRET: SECRET, RAZORPAY_WEBHOOK_SECRET: 'whsec' })[key],
  };
  const billing = {
    selectPlan: jest.fn().mockResolvedValue({ planId: 'pro', currentPeriodEnd: new Date() }),
    grantAddon: jest.fn().mockResolvedValue({ addons: [] }),
    getSubscription: jest.fn().mockResolvedValue({ planId: 'pro' }),
    getPlan: jest.fn().mockResolvedValue({ name: 'Pro' }),
  };
  const invoices = { issue: jest.fn().mockResolvedValue({}) };
  const paidRow = orderRow ? { ...orderRow, _id: new Types.ObjectId(), status: 'paid', paidAt: new Date() } : null;
  const orders = {
    findOne: jest.fn(() => ({ lean: () => ({ exec: () => Promise.resolve(orderRow) }) })),
    findOneAndUpdate: jest.fn(() => ({ exec: () => Promise.resolve(paidRow) })),
    exists: jest.fn(() => ({ exec: () => Promise.resolve(orderRow ? { _id: 1 } : null) })),
    updateOne: jest.fn(() => ({ exec: () => Promise.resolve({}) })),
  };
  const svc = new RazorpayGatewayService(config as never, billing as never, invoices as never, orders as never);
  return { svc, billing, invoices, orders };
}

const order = {
  orderId: 'order_1',
  userId: new Types.ObjectId(USER_ID),
  userEmail: 'a@b.c',
  planId: 'pro',
  kind: 'plan',
  amountInr: 8400,
};

describe('RazorpayGatewayService.verifyPayment', () => {
  it('activates the plan when the signature matches', async () => {
    const { svc, billing, invoices } = makeService(order);
    const signature = createHmac('sha256', SECRET).update('order_1|pay_1').digest('hex');
    const result = await svc.verifyPayment(USER_ID, {
      razorpay_order_id: 'order_1',
      razorpay_payment_id: 'pay_1',
      razorpay_signature: signature,
    });
    expect(result.verified).toBe(true);
    expect(billing.selectPlan).toHaveBeenCalledWith(USER_ID, 'pro');
    expect(invoices.issue).toHaveBeenCalledWith(expect.objectContaining({ method: 'razorpay', sourceKey: 'razorpay:order_1' }));
  });

  it('rejects a wrong signature without activating', async () => {
    const { svc, billing, orders } = makeService(order);
    await expect(
      svc.verifyPayment(USER_ID, { razorpay_order_id: 'order_1', razorpay_payment_id: 'pay_1', razorpay_signature: 'bad' }),
    ).rejects.toThrow('signature');
    expect(orders.findOneAndUpdate).not.toHaveBeenCalled();
    expect(billing.selectPlan).not.toHaveBeenCalled();
  });

  it('rejects missing fields', async () => {
    const { svc } = makeService(order);
    await expect(svc.verifyPayment(USER_ID, { razorpay_order_id: 'order_1' })).rejects.toThrow('required');
  });

  it("refuses another user's order", async () => {
    const { svc, billing } = makeService(order);
    const signature = createHmac('sha256', SECRET).update('order_1|pay_1').digest('hex');
    await expect(
      svc.verifyPayment(new Types.ObjectId().toHexString(), {
        razorpay_order_id: 'order_1',
        razorpay_payment_id: 'pay_1',
        razorpay_signature: signature,
      }),
    ).rejects.toThrow('not found');
    expect(billing.selectPlan).not.toHaveBeenCalled();
  });
});

describe('RazorpayGatewayService.handleWebhook', () => {
  it('activates on order.paid with a valid signature', async () => {
    const { svc, billing } = makeService(order);
    const raw = JSON.stringify({
      event: 'order.paid',
      payload: { order: { entity: { id: 'order_1' } }, payment: { entity: { id: 'pay_1', order_id: 'order_1' } } },
    });
    const sig = createHmac('sha256', 'whsec').update(raw).digest('hex');
    await expect(svc.handleWebhook(raw, sig)).resolves.toMatchObject({ handled: true });
    expect(billing.selectPlan).toHaveBeenCalledWith(USER_ID, 'pro');
  });

  it('rejects a bad webhook signature', async () => {
    const { svc } = makeService(order);
    await expect(svc.handleWebhook('{}', 'bad')).rejects.toThrow('Invalid Razorpay signature');
  });
});

describe('RazorpayGatewayService mobile hosted checkout', () => {
  const mobileOrder = { ...order, channel: 'mobile', returnUrl: 'tradeaimobile://plan', amountPaise: 840000, currency: 'INR', status: 'created' };

  it('refuses a return URL that is not the app', async () => {
    const { svc } = makeService(mobileOrder);
    await expect(svc.createMobileCheckout(USER_ID, 'a@b.c', 'pro', 'https://evil.example', 'http://api')).rejects.toThrow('returnUrl');
  });

  it('does not render the pay page without the right token', async () => {
    const { svc } = makeService(mobileOrder);
    const page = await svc.renderCheckoutPage('order_1', 'wrong', 'http://api');
    expect(page.html).toContain('not valid');
    expect(page.html).not.toContain('checkout.razorpay.com');
  });

  it('renders the pay page with callback_url for a valid token', async () => {
    const { svc } = makeService(mobileOrder);
    const token = createHmac('sha256', SECRET).update('page:order_1').digest('hex').slice(0, 32);
    const page = await svc.renderCheckoutPage('order_1', token, 'http://api');
    expect(page.html).toContain('checkout.razorpay.com/v1/checkout.js');
    expect(page.html).toContain('http://api/billing/razorpay-checkout/callback');
    expect(page.html).toContain('"order_id":"order_1"');
  });

  it('callback activates and returns to the app on a valid signature', async () => {
    const { svc, billing } = makeService(mobileOrder);
    const signature = createHmac('sha256', SECRET).update('order_1|pay_1').digest('hex');
    const page = await svc.handleCheckoutCallback({
      razorpay_order_id: 'order_1',
      razorpay_payment_id: 'pay_1',
      razorpay_signature: signature,
    });
    expect(billing.selectPlan).toHaveBeenCalledWith(USER_ID, 'pro');
    expect(page.html).toContain('tradeaimobile://plan?razorpay=success');
  });

  it('callback does not activate on a bad signature', async () => {
    const { svc, billing } = makeService(mobileOrder);
    const page = await svc.handleCheckoutCallback({
      razorpay_order_id: 'order_1',
      razorpay_payment_id: 'pay_1',
      razorpay_signature: 'bad',
    });
    expect(billing.selectPlan).not.toHaveBeenCalled();
    expect(page.html).toContain('razorpay=failed');
  });

  it('callback reports a failed payment back to the app', async () => {
    const { svc, billing } = makeService(mobileOrder);
    const page = await svc.handleCheckoutCallback({
      error: { description: 'Card declined', metadata: JSON.stringify({ order_id: 'order_1', payment_id: 'pay_1' }) },
    });
    expect(billing.selectPlan).not.toHaveBeenCalled();
    expect(page.html).toContain('razorpay=failed');
    expect(page.html).toContain('Card declined');
  });
});
