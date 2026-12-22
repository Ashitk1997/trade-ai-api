import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { accountBlock, BLOCKED_MESSAGE, forgetAccountBlock, setAccountBlockLookup } from './account-block';
import { AuthGuard } from './auth.guard';

const context = (token: string) => ({
  switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }) }),
}) as never;

describe('account block (ban)', () => {
  const jwt = new JwtService({ secret: 'test-secret' });
  const guard = new AuthGuard(jwt);
  const token = jwt.sign({ sub: 'u1', email: 'a@b.com', role: 'user' });
  afterEach(() => setAccountBlockLookup(null));

  it('signs a banned user out with the blocked message', async () => {
    setAccountBlockLookup(async () => ({ showMessage: true }));
    await expect(guard.canActivate(context(token))).rejects.toThrow(BLOCKED_MESSAGE);
  });

  it('without the message, looks like an ended session', async () => {
    setAccountBlockLookup(async () => ({ showMessage: false }));
    const error = await guard.canActivate(context(token)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as Error).message).not.toContain('blocked');
  });

  it('lets others through', async () => {
    setAccountBlockLookup(async () => null);
    await expect(guard.canActivate(context(token))).resolves.toBe(true);
  });

  it('reads at most every 30 s, and at once after forget', async () => {
    const lookup = jest.fn().mockResolvedValue(null);
    setAccountBlockLookup(lookup);
    await accountBlock('u2', 1_000);
    await accountBlock('u2', 20_000);
    expect(lookup).toHaveBeenCalledTimes(1);
    await accountBlock('u2', 32_000);
    expect(lookup).toHaveBeenCalledTimes(2);
    forgetAccountBlock('u2');
    await accountBlock('u2', 33_000);
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it('a failed read lets the request through', async () => {
    setAccountBlockLookup(async () => { throw new Error('db down'); });
    await expect(accountBlock('u3')).resolves.toBeNull();
  });
});
