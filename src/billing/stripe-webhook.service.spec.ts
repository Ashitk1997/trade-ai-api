jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: Function) => target,
  Logger: class Logger { log() {} warn() {} },
}));
jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
}));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));

import { StripeWebhookService } from './stripe-webhook.service';
import type { BillingService } from './billing.service';

describe('StripeWebhookService', () => {
  it('rejects invalid signatures', () => {
    const billing = { selectPlan: jest.fn() } as unknown as BillingService;
    const config = { get: () => 'whsec_test_secret' };
    const svc = new StripeWebhookService(config as never, billing);
    expect(svc.verifySignature('{}', 't=1,v1=bad')).toBe(false);
  });

  it('handles checkout.session.completed metadata', async () => {
    const billing = {
      selectPlan: jest.fn().mockResolvedValue(undefined),
      saveStripeCustomerId: jest.fn().mockResolvedValue(undefined),
    } as unknown as BillingService;
    const config = { get: () => '' };
    const svc = new StripeWebhookService(config as never, billing);
    const raw = JSON.stringify({
      type: 'checkout.session.completed',
      data: {
        object: {
          customer: 'cus_test123',
          metadata: { userId: '507f1f77bcf86cd799439011', planId: 'pro' },
        },
      },
    });
    const result = await svc.handleEvent(raw);
    expect(result.handled).toBe(true);
    expect(billing.selectPlan).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'pro');
    expect(billing.saveStripeCustomerId).toHaveBeenCalledWith('507f1f77bcf86cd799439011', 'cus_test123');
  });
});