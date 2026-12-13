import { compare } from 'bcryptjs';

jest.mock('@nestjs/common', () => {
  class BadRequestException extends Error {}
  class ConflictException extends Error {}
  class UnauthorizedException extends Error {}
  class Logger {
    log() {}
    warn() {}
  }
  return {
    BadRequestException,
    ConflictException,
    Injectable: () => (target: Function) => target,
    Logger,
    UnauthorizedException,
  };
});

jest.mock('@nestjs/mongoose', () => ({ InjectModel: () => () => undefined }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class JwtService {} }));
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }));
jest.mock('mongoose', () => ({ Model: class Model {} }));
jest.mock('../users/user.schema', () => ({ User: class User {} }));

import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  const userId = '507f1f77bcf86cd799439011';
  const password = 'A-long-passphrase!24';
  let users: {
    create: jest.Mock;
    findOne: jest.Mock;
    find: jest.Mock;
    findById: jest.Mock;
    exists: jest.Mock;
    updateOne: jest.Mock;
  };
  let jwt: { sign: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    users = {
      create: jest.fn(),
      findOne: jest.fn(),
      find: jest.fn(),
      findById: jest.fn(),
      exists: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    jwt = { sign: jest.fn().mockReturnValue('signed-access-token') };
    const config = { get: () => '' };
    service = new AuthService(users as never, jwt as never, config as never);
  });

  it('stores a password hash and returns no credential material', async () => {
    users.create.mockImplementation(async (record) => ({
      ...record,
      _id: { toString: () => userId },
      role: 'user',
    }));

    const result = await service.register({ email: ' Trader@Example.com ', password });

    const savedUser = users.create.mock.calls[0][0] as { email: string; passwordHash: string };
    expect(savedUser.email).toBe('trader@example.com');
    expect(savedUser.passwordHash).not.toBe(password);
    await expect(compare(password, savedUser.passwordHash)).resolves.toBe(true);
    expect(result).toEqual({
      accessToken: 'signed-access-token',
      tokenType: 'Bearer',
      user: { id: userId, email: 'trader@example.com', phone: null, role: 'user' },
    });
    expect(JSON.stringify(result)).not.toContain('password');
  });

  it('returns a generic authentication error for an unknown account', async () => {
    const exec = jest.fn().mockResolvedValue(null);
    users.findOne.mockReturnValue({ select: jest.fn().mockReturnValue({ exec }) });

    await expect(service.login({ email: 'missing@example.com', password })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('maps Mongo duplicate-email conflicts to a client conflict', async () => {
    users.create.mockRejectedValue({ code: 11000 });

    await expect(service.register({ email: 'trader@example.com', password })).rejects.toBeInstanceOf(ConflictException);
  });

  it('registers with a mobile number only, stored with +91', async () => {
    users.create.mockImplementation(async (record) => ({ ...record, _id: { toString: () => userId }, role: 'user' }));

    const result = await service.register({ phone: '98765 43210', password });

    const saved = users.create.mock.calls[0][0] as { email?: string; phone: string };
    expect(saved.phone).toBe('+919876543210');
    expect(saved.email).toBeUndefined();
    expect(result.user).toEqual({ id: userId, email: '+919876543210', phone: '+919876543210', role: 'user' });
  });

  it('needs an email or a mobile number', async () => {
    await expect(service.register({ password })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.register({ phone: '12345', password })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a mobile number already on another account', async () => {
    users.exists.mockResolvedValue({ _id: 'x' });
    await expect(service.register({ phone: '9876543210', password })).rejects.toBeInstanceOf(ConflictException);
  });

  it('signs in with a mobile number', async () => {
    const { hash } = await import('bcryptjs');
    const passwordHash = await hash(password, 4);
    const exec = jest.fn().mockResolvedValue([{ _id: { toString: () => userId }, phone: '+919876543210', role: 'user', passwordHash }]);
    users.find.mockReturnValue({ select: () => ({ limit: () => ({ exec }) }) });

    const result = await service.login({ identifier: '+91 98765 43210', password });

    expect(users.find).toHaveBeenCalledWith({ phone: '+919876543210' });
    expect(result.user.email).toBe('+919876543210');
  });

  it('refuses a mobile number shared by two accounts', async () => {
    const exec = jest.fn().mockResolvedValue([{}, {}]);
    users.find.mockReturnValue({ select: () => ({ limit: () => ({ exec }) }) });
    await expect(service.login({ identifier: '9876543210', password })).rejects.toBeInstanceOf(UnauthorizedException);
  });

  describe('changeEmail', () => {
    const accountWith = async (fields: Record<string, unknown>) => {
      const { hash } = await import('bcryptjs');
      const doc = { _id: userId, role: 'user', passwordHash: await hash(password, 4), ...fields };
      users.findById.mockImplementation(() => ({
        select: () => ({ exec: async () => doc }),
        exec: async () => ({ ...doc, _id: { toString: () => userId } }),
      }));
      return doc;
    };

    it('adds an email to a mobile-only account and returns a new token', async () => {
      await accountWith({ phone: '+919876543210' });
      const result = await service.changeEmail(userId, { email: ' New@Example.com ', currentPassword: password });
      expect(users.updateOne).toHaveBeenCalledWith({ _id: userId }, { $set: { email: 'new@example.com' } });
      expect(result.accessToken).toBe('signed-access-token');
    });

    it('needs the right password', async () => {
      await accountWith({ phone: '+919876543210' });
      await expect(service.changeEmail(userId, { email: 'a@b.com', currentPassword: 'wrong' })).rejects.toBeInstanceOf(UnauthorizedException);
      expect(users.updateOne).not.toHaveBeenCalled();
    });

    it('refuses an email used by another account', async () => {
      await accountWith({ email: 'old@example.com' });
      users.exists.mockResolvedValue({ _id: 'other' });
      await expect(service.changeEmail(userId, { email: 'taken@example.com', currentPassword: password })).rejects.toBeInstanceOf(ConflictException);
    });

    it('removes the email only when a mobile number is left to sign in with', async () => {
      await accountWith({ email: 'old@example.com' });
      await expect(service.changeEmail(userId, { email: '', currentPassword: password })).rejects.toBeInstanceOf(BadRequestException);
      await accountWith({ email: 'old@example.com', phone: '+919876543210' });
      await service.changeEmail(userId, { email: '', currentPassword: password });
      expect(users.updateOne).toHaveBeenCalledWith({ _id: userId }, { $unset: { email: '' } });
    });
  });
});
