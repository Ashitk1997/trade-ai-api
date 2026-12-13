jest.mock('@nestjs/common', () => ({
  BadRequestException: class BadRequestException extends Error {},
  Injectable: () => (target: Function) => target,
  NotFoundException: class NotFoundException extends Error {},
}));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));

import { AdminService } from './admin.service';
import type { BillingService } from '../billing/billing.service';

describe('AdminService', () => {
  it('blocks self role change', async () => {
    const id = '507f1f77bcf86cd799439011';
    const svc = new AdminService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(svc.setUserRole(id, id, 'user')).rejects.toBeTruthy();
  });

  it('delegates plan change to billing', async () => {
    const actor = '507f1f77bcf86cd799439012';
    const target = '507f1f77bcf86cd799439011';
    const users = {
      findById: jest.fn().mockReturnValue({ exec: () => Promise.resolve({ email: 'a@b.com', save: jest.fn() }) }),
    };
    const billing = { selectPlan: jest.fn().mockResolvedValue({ planId: 'pro' }) } as unknown as BillingService;
    const auditLogs = { create: jest.fn().mockResolvedValue(undefined) };
    const svc = new AdminService(
      users as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      auditLogs as never,
      billing,
    );
    await svc.setUserPlan(actor, target, 'pro');
    expect(billing.selectPlan).toHaveBeenCalledWith(target, 'pro');
    expect(auditLogs.create).toHaveBeenCalled();
  });
});