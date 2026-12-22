jest.mock('@nestjs/common', () => ({
  BadRequestException: class BadRequestException extends Error {},
  Injectable: () => (target: Function) => target,
  NotFoundException: class NotFoundException extends Error {},
  UnauthorizedException: class UnauthorizedException extends Error {},
  Logger: class Logger { warn() {} },
}));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  InjectConnection: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));

// The ban service pulls in the broker and Telegram modules; the tests pass their own.
jest.mock('./account-ban.service', () => ({ AccountBanService: class AccountBanService {} }));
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
      {} as never,
    );
    await svc.setUserPlan(actor, target, 'pro');
    expect(billing.selectPlan).toHaveBeenCalledWith(target, 'pro');
    expect(auditLogs.create).toHaveBeenCalled();
  });

  describe('ban', () => {
    const actor = '507f1f77bcf86cd799439012';
    const target = '507f1f77bcf86cd799439011';
    const setup = (role = 'user') => {
      const user: Record<string, unknown> = { email: 'a@b.com', role, suspended: false, save: jest.fn() };
      const users = { findById: jest.fn().mockReturnValue({ exec: () => Promise.resolve(user) }) };
      const auditLogs = { create: jest.fn().mockResolvedValue(undefined) };
      const bans = { stopEverything: jest.fn().mockResolvedValue({ autoTradeSessions: 2 }) };
      const svc = new AdminService(
        users as never, {} as never, {} as never, {} as never, {} as never, auditLogs as never, {} as never, bans as never,
      );
      return { svc, user, bans, auditLogs };
    };

    it('bans with the reason and the message, and stops everything the user runs', async () => {
      const { svc, user, bans, auditLogs } = setup();
      const result = await svc.setUserSuspended(actor, target, true, { reason: ' Payment fraud ', showMessage: false });
      expect(user).toMatchObject({ suspended: true, banReason: 'Payment fraud', bannedBy: actor, banShowMessage: false });
      expect(user.bannedAt).toBeInstanceOf(Date);
      expect(bans.stopEverything).toHaveBeenCalledWith(target);
      expect(auditLogs.create).toHaveBeenCalledWith(expect.objectContaining({ action: 'user.ban' }));
      expect(result).toMatchObject({ suspended: true, banReason: 'Payment fraud', banShowMessage: false });
    });

    it('shows the blocked message unless the owner turns it off', async () => {
      const { svc, user } = setup();
      await svc.setUserSuspended(actor, target, true);
      expect(user.banShowMessage).toBe(true);
    });

    it('unban clears the ban and switches nothing back on', async () => {
      const { svc, user, bans } = setup();
      await svc.setUserSuspended(actor, target, true, { reason: 'x' });
      await svc.setUserSuspended(actor, target, false);
      expect(user).toMatchObject({ suspended: false, banReason: undefined, bannedAt: undefined, banShowMessage: undefined });
      expect(bans.stopEverything).toHaveBeenCalledTimes(1);
    });

    it('never bans the owner or oneself', async () => {
      await expect(setup('super_admin').svc.setUserSuspended(actor, target, true)).rejects.toBeTruthy();
      await expect(setup().svc.setUserSuspended(target, target, true)).rejects.toBeTruthy();
    });
  });
});
