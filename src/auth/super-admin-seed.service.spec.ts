import { compare } from 'bcryptjs';

jest.mock('@nestjs/common', () => {
  class Logger {
    log = jest.fn();
    warn = jest.fn();
    error = jest.fn();
  }
  return { Injectable: () => (target: Function) => target, Logger };
});
jest.mock('@nestjs/mongoose', () => ({ InjectModel: () => () => undefined }));
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }));
jest.mock('mongoose', () => ({ Model: class Model {} }));
jest.mock('../users/user.schema', () => ({ User: class User {} }));

import { SuperAdminSeedService } from './super-admin-seed.service';
import { planSuperAdminSeed } from './super-admin-seed.util';

const GOOD = 'Strong-Passw0rd!';

describe('planSuperAdminSeed', () => {
  it('does nothing when not configured', () => {
    expect(planSuperAdminSeed(undefined, undefined)).toEqual({ action: 'skip', reason: 'not_configured' });
    expect(planSuperAdminSeed('  ', '')).toEqual({ action: 'skip', reason: 'not_configured' });
  });

  it('refuses half a configuration, a bad email or a weak password, without echoing the password', () => {
    expect(planSuperAdminSeed('a@b.com', '').action).toBe('invalid');
    expect(planSuperAdminSeed('', GOOD).action).toBe('invalid');
    expect(planSuperAdminSeed('not-an-email', GOOD).action).toBe('invalid');
    const weak = planSuperAdminSeed('a@b.com', 'short1!A');
    expect(weak.action).toBe('invalid');
    expect(JSON.stringify(weak)).not.toContain('short1!A');
    expect(planSuperAdminSeed('a@b.com', 'alllowercase123!').action).toBe('invalid');
  });

  it('normalises the email', () => {
    expect(planSuperAdminSeed('  Admin@Example.COM ', GOOD)).toEqual({ action: 'seed', email: 'admin@example.com', password: GOOD });
  });
});

describe('SuperAdminSeedService', () => {
  function make(env: Record<string, string | undefined>, existing: boolean) {
    const users = {
      exists: jest.fn(() => ({ exec: async () => (existing ? { _id: 'x' } : null) })),
      create: jest.fn(async (doc: unknown) => doc),
    };
    const config = { get: (k: string) => env[k] };
    return { users, service: new SuperAdminSeedService(users as never, config as never) };
  }

  it('creates a super admin with a bcrypt hash when the email is new', async () => {
    const { users, service } = make({ SUPER_ADMIN_SEED_EMAIL: 'Owner@Example.com', SUPER_ADMIN_SEED_PASSWORD: GOOD }, false);
    await expect(service.seed()).resolves.toBe('created');
    const doc = users.create.mock.calls[0][0] as { email: string; role: string; passwordHash: string };
    expect(doc.email).toBe('owner@example.com');
    expect(doc.role).toBe('super_admin');
    expect(doc.passwordHash).not.toBe(GOOD);
    await expect(compare(GOOD, doc.passwordHash)).resolves.toBe(true);
  });

  it('leaves an existing user untouched', async () => {
    const { users, service } = make({ SUPER_ADMIN_SEED_EMAIL: 'owner@example.com', SUPER_ADMIN_SEED_PASSWORD: GOOD }, true);
    await expect(service.seed()).resolves.toBe('exists');
    expect(users.create).not.toHaveBeenCalled();
  });

  it('treats a concurrent insert (duplicate key) as existing', async () => {
    const { users, service } = make({ SUPER_ADMIN_SEED_EMAIL: 'owner@example.com', SUPER_ADMIN_SEED_PASSWORD: GOOD }, false);
    users.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
    await expect(service.seed()).resolves.toBe('exists');
  });

  it('does nothing when not configured or invalid, and never throws on boot', async () => {
    const empty = make({}, false);
    await expect(empty.service.seed()).resolves.toBe('not_configured');
    const weak = make({ SUPER_ADMIN_SEED_EMAIL: 'owner@example.com', SUPER_ADMIN_SEED_PASSWORD: 'weak' }, false);
    await expect(weak.service.seed()).resolves.toBe('invalid');
    expect(empty.users.create).not.toHaveBeenCalled();
    expect(weak.users.create).not.toHaveBeenCalled();

    const broken = make({ SUPER_ADMIN_SEED_EMAIL: 'owner@example.com', SUPER_ADMIN_SEED_PASSWORD: GOOD }, false);
    broken.users.create.mockRejectedValueOnce(new Error('db down'));
    await expect(broken.service.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});
