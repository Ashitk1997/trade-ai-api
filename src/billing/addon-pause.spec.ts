import { isPaidPlanActive } from './billing.service';
import { addonCurrentEnd, addonPauseChange, isAddonActive } from './plan-features';

jest.mock('@nestjs/common', () => ({
  BadRequestException: class extends Error {},
  ForbiddenException: class extends Error {},
  NotFoundException: class extends Error {},
  Logger: class { warn() {} },
  Injectable: () => () => undefined,
  Optional: () => () => undefined,
  Inject: () => () => undefined,
}));
jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
  Prop: () => () => undefined,
  Schema: () => () => undefined,
  SchemaFactory: { createForClass: () => ({ index: () => undefined }) },
}));

const DAY = 86_400_000;
const now = new Date('2026-12-13T10:00:00Z');
const at = (days: number) => new Date(now.getTime() + days * DAY);

describe('add-on pause', () => {
  it('pauses a bought add-on when the plan is not active, keeping the time left', () => {
    const change = addonPauseChange(
      { planId: 'telegram_addon', source: 'payment', currentPeriodEnd: at(10), grantedAt: at(-20) },
      false,
      now,
    );
    expect(change).toEqual({ pause: { at: now, remainingMs: 10 * DAY } });
  });

  it('pauses from the moment the plan ended, not from when it was noticed', () => {
    const change = addonPauseChange(
      { planId: 'telegram_addon', source: 'payment', currentPeriodEnd: at(10), grantedAt: at(-20) },
      false,
      now,
      at(-3),
    );
    expect(change).toEqual({ pause: { at: at(-3), remainingMs: 13 * DAY } });
  });

  it('never pauses from before the add-on was granted', () => {
    const change = addonPauseChange(
      { planId: 'telegram_addon', source: 'payment', currentPeriodEnd: at(30), grantedAt: now },
      false,
      now,
      at(-3),
    );
    expect(change).toEqual({ pause: { at: now, remainingMs: 30 * DAY } });
  });

  it('leaves owner-granted and free-trial add-ons running without a plan', () => {
    expect(addonPauseChange({ planId: 'x', source: 'admin', currentPeriodEnd: at(5) }, false, now)).toBeNull();
    expect(addonPauseChange({ planId: 'x', source: 'trial', currentPeriodEnd: at(1) }, false, now)).toBeNull();
  });

  it('does nothing to an add-on that already ended', () => {
    expect(addonPauseChange({ planId: 'x', source: 'payment', currentPeriodEnd: at(-1) }, false, now)).toBeNull();
  });

  it('a paused add-on is not active', () => {
    expect(isAddonActive({ planId: 'x', currentPeriodEnd: at(-3), pausedRemainingMs: 13 * DAY }, now)).toBe(false);
  });

  it('resumes with the time that was left once a plan is active', () => {
    const change = addonPauseChange(
      { planId: 'x', source: 'payment', currentPeriodEnd: at(-3), pausedRemainingMs: 13 * DAY },
      true,
      now,
    );
    expect(change).toEqual({ resume: { end: at(13) } });
  });

  it('extending a paused add-on counts its remaining time from now', () => {
    expect(addonCurrentEnd({ planId: 'x', currentPeriodEnd: at(-3), pausedRemainingMs: 4 * DAY }, now)).toEqual(at(4));
    expect(addonCurrentEnd({ planId: 'x', currentPeriodEnd: at(2) }, now)).toEqual(at(2));
  });

  it('only an active paid plan counts (free trial does not)', () => {
    expect(isPaidPlanActive('active', { active: false })).toBe(true);
    expect(isPaidPlanActive('trialing', { active: true })).toBe(false);
    expect(isPaidPlanActive('past_due', { active: false })).toBe(false);
    expect(isPaidPlanActive('active', { active: false, marketOpenDaysOnly: true })).toBe(false);
    expect(isPaidPlanActive('active', { active: true, marketOpenDaysOnly: true })).toBe(true);
  });
});
