import {
  evaluateDailyProfitLock,
  istDayKey,
  normalizeAccountDailyMinProfitApproachUsd,
  normalizeProfitLockGivebackPct,
  profitLockBlocksNewOrder,
  profitLockGateChanged,
  profitLockLevel,
  type AccountDailyMinProfitGateState,
} from './account-daily-min-profit.util';

describe('daily profit lock', () => {
  const day = '2026-12-13';
  const fresh: AccountDailyMinProfitGateState = { istDay: day, minProfitMet: false };
  const step = (total: number, gate: AccountDailyMinProfitGateState, givebackPct = 30, startUsd = 50) =>
    evaluateDailyProfitLock({ totalPnlUsd: total, startUsd, givebackPct, gate, now: new Date('2026-12-13T10:00:00Z') });

  it('never acts on a day in loss or below the start', () => {
    for (const total of [-143, 0, 12, 49.99]) {
      const r = step(total, fresh);
      expect(r.shouldCloseAll).toBe(false);
      expect(r.gate.minProfitMet).toBe(false);
      expect(r.gate.lockHit).toBeUndefined();
    }
  });

  it('arms at the start and trails the peak; the lock only moves up', () => {
    let g = step(50, fresh).gate;
    expect(g).toMatchObject({ minProfitMet: true, peakPnlUsd: 50, lockUsd: 35 });
    g = step(120, g).gate;
    expect(g).toMatchObject({ peakPnlUsd: 120, lockUsd: 84 });
    const r = step(100, g);
    expect(r.shouldCloseAll).toBe(false);
    expect(r.gate).toMatchObject({ peakPnlUsd: 120, lockUsd: 84 });
  });

  it('profit is unlimited: no close while the P&L keeps rising', () => {
    let g = fresh;
    for (const total of [50, 200, 1000, 5000]) {
      const r = step(total, g);
      expect(r.shouldCloseAll).toBe(false);
      g = r.gate;
    }
    expect(g.lockUsd).toBe(3500);
  });

  it('closes everything when the P&L falls back to the lock and stays locked for the day', () => {
    let g = step(120, step(50, fresh).gate).gate;
    const hit = step(84, g);
    expect(hit.shouldCloseAll).toBe(true);
    expect(hit.gate).toMatchObject({ lockHit: true, floorGuardActive: true, lockUsd: 84 });
    expect(hit.gate.stopReason).toContain('$84');
    g = hit.gate;
    // Even if the P&L recovers, the day stays flat (also retries a failed close).
    expect(step(300, g).shouldCloseAll).toBe(true);
  });

  it('a gap through the lock (even into loss) still closes, since the lock was armed by profit', () => {
    const g = step(60, fresh).gate;
    expect(step(-20, g).shouldCloseAll).toBe(true);
  });

  it('a giveback change never lowers an existing lock', () => {
    const g = step(100, step(50, fresh).gate, 30).gate; // lock 70
    expect(step(95, g, 60).gate.lockUsd).toBe(70);
  });

  it('is off when the start is 0', () => {
    expect(evaluateDailyProfitLock({ totalPnlUsd: 500, startUsd: 0, givebackPct: 30, gate: fresh }).shouldCloseAll).toBe(false);
  });

  it('normalizes the giveback to 5–90 % (default 30)', () => {
    expect(normalizeProfitLockGivebackPct(undefined)).toBe(30);
    expect(normalizeProfitLockGivebackPct(0)).toBe(30);
    expect(normalizeProfitLockGivebackPct(2)).toBe(5);
    expect(normalizeProfitLockGivebackPct(99)).toBe(90);
    expect(profitLockLevel(200, 25)).toBe(150);
  });

  it('refuses new orders only after today\'s lock was hit', () => {
    const hit = { dailyMinProfitUsd: 50, dailyMinProfitGate: { istDay: day, lockHit: true } };
    expect(profitLockBlocksNewOrder(hit, day)).toContain('No order was sent');
    expect(profitLockBlocksNewOrder({ ...hit, dailyMinProfitGate: { istDay: '2026-12-12', lockHit: true } }, day)).toBeNull();
    expect(profitLockBlocksNewOrder({ ...hit, dailyMinProfitGate: { istDay: day, lockHit: false } }, day)).toBeNull();
    expect(profitLockBlocksNewOrder({ ...hit, dailyMinProfitUsd: 0 }, day)).toBeNull();
    expect(profitLockBlocksNewOrder({ dailyMinProfitUsd: 50 }, day)).toBeNull();
  });

  describe('keep trading after the lock (opt-in)', () => {
    const at = (total: number, gate: AccountDailyMinProfitGateState, keepTrading?: boolean) =>
      evaluateDailyProfitLock({ totalPnlUsd: total, startUsd: 50, givebackPct: 30, gate, keepTrading, now: new Date('2026-12-13T10:00:00Z') });
    const armedAt120 = () => step(120, step(50, fresh).gate).gate;

    it('is off unless explicitly turned on', () => {
      expect(at(84, armedAt120()).gate.lockHit).toBe(true);
      expect(at(84, armedAt120(), false).gate.lockHit).toBe(true);
    });

    it('closes once at the hit and re-arms at once from the booked profit', () => {
      const hit = at(84, armedAt120(), true);
      expect(hit.shouldCloseAll).toBe(true);
      expect(hit.gate).toMatchObject({ lockHit: false, peakPnlUsd: 84, lockUsd: 58.8, bankedUsd: 84, lockCount: 1 });
      // Next tick: nothing more is closed, so re-entries keep running.
      expect(at(80, hit.gate, true).shouldCloseAll).toBe(false);
    });

    it('trails a new peak and books again at the next hit', () => {
      let g = at(84, armedAt120(), true).gate;
      g = at(150, g, true).gate;
      expect(g.lockUsd).toBe(105);
      const hit2 = at(105, g, true);
      expect(hit2.shouldCloseAll).toBe(true);
      expect(hit2.gate).toMatchObject({ lockHit: false, bankedUsd: 105, lockUsd: 73.5, lockCount: 2 });
    });

    it('a gap into loss closes once and disarms until the start is reached again', () => {
      const r = at(-20, step(60, fresh).gate, true);
      expect(r.shouldCloseAll).toBe(true);
      expect(r.gate).toMatchObject({ lockHit: false, minProfitMet: false, lockCount: 1 });
      expect(at(30, r.gate, true).shouldCloseAll).toBe(false);
    });

    it('a day locked under the old mode re-arms without closing when turned on', () => {
      const locked = at(84, armedAt120(), false).gate;
      const r = at(90, locked, true);
      expect(r.shouldCloseAll).toBe(false);
      expect(r.gate).toMatchObject({ lockHit: false, lockUsd: 63 });
    });

    it('never refuses a new order', () => {
      const acc = { dailyMinProfitUsd: 50, dailyProfitLockKeepTrading: true, dailyMinProfitGate: { istDay: day, lockHit: true } };
      expect(profitLockBlocksNewOrder(acc, day)).toBeNull();
    });
  });

  it('detects gate changes worth saving', () => {
    const g = step(80, fresh).gate;
    expect(profitLockGateChanged(g, fresh)).toBe(true);
    expect(profitLockGateChanged(g, { ...g })).toBe(false);
  });

  it('uses the IST calendar day', () => {
    expect(istDayKey(new Date('2026-12-12T18:29:00Z'))).toBe('2026-12-12');
    expect(istDayKey(new Date('2026-12-12T18:31:00Z'))).toBe('2026-12-13');
  });

  it('keeps the legacy band default', () => {
    expect(normalizeAccountDailyMinProfitApproachUsd(undefined, 100)).toBe(10);
  });
});
