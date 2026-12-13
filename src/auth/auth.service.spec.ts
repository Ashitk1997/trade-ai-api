import { compare } from 'bcryptjs';

jest.mock('@nestjs/common', () => {
  class ConflictException extends Error {}
  class UnauthorizedException extends Error {}
  return {
    ConflictException,
    Injectable: () => (target: Function) => target,
    UnauthorizedException,
  };
});

jest.mock('@nestjs/mongoose', () => ({ InjectModel: () => () => undefined }));
jest.mock('@nestjs/jwt', () => ({ JwtService: class JwtService {} }));
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }));
jest.mock('mongoose', () => ({ Model: class Model {} }));
jest.mock('../users/user.schema', () => ({ User: class User {} }));

import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  const userId = '507f1f77bcf86cd799439011';
  const password = 'A-long-passphrase!24';
  let users: {
    create: jest.Mock;
    findOne: jest.Mock;
    findById: jest.Mock;
  };
  let jwt: { sign: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    users = {
      create: jest.fn(),
      findOne: jest.fn(),
      findById: jest.fn(),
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
      user: { id: userId, email: 'trader@example.com', role: 'user' },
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
});