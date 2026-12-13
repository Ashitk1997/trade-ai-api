import {
  lossGuardDistance,
  lossGuardLevels,
  lossGuardUsdDistance,
  lossGuardPipSize,
  lossGuardShouldExit,
  lossGuardStopStillWide,
  lossGuardWaitDecision,
  normalizeLossGuard,
} from './loss-guard.util';

describe('loss guard', () => {
  it('is off unless enabled, and clamps input', () => {
    expect(normalizeLossGuard(undefined).enabled).toBe(false);
    expect(normalizeLossGuard({ enabled: false, bufferPips: 5 }).enabled).toBe(false);
    expect(normalizeLossGuard({ enabled: true, bufferPips: 0, reEntryDelaySec: 0 })).toEqual({ enabled: true, bufferMode: 'pips', bufferPips: 1, bufferUsdPer001: 1, reEntryDelaySec: 3, aiReentry: false, aiReentrySlPoints: 5, aiReentryMinScore: 5 });
    expect(normalizeLossGuard({ enabled: true })).toEqual({ enabled: true, bufferMode: 'pips', bufferPips: 30, bufferUsdPer001: 1, reEntryDelaySec: 10, aiReentry: false, aiReentrySlPoints: 5, aiReentryMinScore: 5 });
  });

  it('dollar mode: saved rows without a mode stay on pips; new settings default to $1 per 0.01 lot', () => {
    expect(normalizeLossGuard(undefined)).toMatchObject({ bufferMode: 'usd', bufferUsdPer001: 1 });
    expect(normalizeLossGuard({ enabled: true, bufferPips: 40 })).toMatchObject({ bufferMode: 'pips', bufferPips: 40 });
    expect(normalizeLossGuard({ enabled: true, bufferMode: 'usd', bufferUsdPer001: 2.5 })).toMatchObject({ bufferMode: 'usd', bufferUsdPer001: 2.5 });
    expect(normalizeLossGuard({ enabled: true, bufferMode: 'usd', bufferUsdPer001: 0 }).bufferUsdPer001).toBe(1);
  });

  it('$X per 0.01 lot is a fixed price distance from the tick value (volume cancels out)', () => {
    const gold = { tickSize: 0.01, tickValue: 1 }; // $1 per 0.01 price per 1 lot
    expect(lossGuardUsdDistance(1, gold)).toBeCloseTo(1); // 0.01 lot loses $1 over 1.00; 0.02 lot loses $2
    expect(lossGuardUsdDistance(0.5, gold)).toBeCloseTo(0.5);
    const eurusd = { tickSize: 0.00001, tickValue: 1 }; // $10 per pip per lot
    expect(lossGuardUsdDistance(1, eurusd)).toBeCloseTo(0.001); // 0.01 lot: $0.10 per pip → $1 = 10 pips
    expect(lossGuardUsdDistance(1, null)).toBeNull();
    expect(lossGuardUsdDistance(1, { tickSize: 0.01, tickValue: 0 })).toBeNull();
  });

  it('builds dollar-mode levels and never guesses without a tick value', () => {
    const settings = { bufferMode: 'usd' as const, bufferPips: 30, bufferUsdPer001: 1 };
    const value = { tickSize: 0.01, tickValue: 1 };
    const d = lossGuardDistance(settings, 'XAUUSD', value);
    expect(lossGuardLevels({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, stopLoss: 3990, distance: d, value })).toEqual({ exitPrice: 3999, stopLoss: 3990 });
    expect(lossGuardLevels({ side: 'SELL', symbol: 'XAUUSD', entryPrice: 4000, stopLoss: 4010, distance: d, value })).toEqual({ exitPrice: 4001, stopLoss: 4010 });
    expect(lossGuardDistance(settings, 'XAUUSD', null)).toBeNull();
    expect(lossGuardLevels({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, stopLoss: 3990, distance: null })).toBeNull();
    // SL inside the dollar buffer: the broker stop already caps the loss.
    expect(lossGuardLevels({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, stopLoss: 3999.5, distance: d, value })).toBeNull();
    // Pips mode still works through the same helper.
    expect(lossGuardDistance({ ...settings, bufferMode: 'pips' }, 'XAUUSD')).toBeCloseTo(3);
  });

  it('knows pip sizes for gold, silver, crypto and FX, including broker suffixes', () => {
    expect(lossGuardPipSize('XAUUSD')).toBe(0.1);
    expect(lossGuardPipSize('XAUUSDm')).toBe(0.1);
    expect(lossGuardPipSize('XAUUSD.r')).toBe(0.1);
    expect(lossGuardPipSize('GOLD#')).toBe(0.1);
    expect(lossGuardPipSize('XAGUSD')).toBe(0.01);
    expect(lossGuardPipSize('BTCUSD')).toBe(1);
    expect(lossGuardPipSize('EURUSD.pro')).toBe(0.0001);
    expect(lossGuardPipSize('USDJPYm')).toBe(0.01);
    expect(lossGuardPipSize('US30')).toBeNull();
    expect(lossGuardPipSize('NAS100')).toBeNull();
  });

  it('BUY 4000 / SL 3990 / 30 pips on gold exits at 3997', () => {
    const levels = lossGuardLevels({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, stopLoss: 3990, bufferPips: 30 });
    expect(levels).toEqual({ exitPrice: 3997, stopLoss: 3990 });
    expect(lossGuardShouldExit('BUY', 3997.4, 3997)).toBe(false);
    expect(lossGuardShouldExit('BUY', 3997, 3997)).toBe(true);
    expect(lossGuardShouldExit('BUY', 3996.2, 3997)).toBe(true);
  });

  it('SELL mirrors it', () => {
    const levels = lossGuardLevels({ side: 'SELL', symbol: 'XAUUSD', entryPrice: 4000, stopLoss: 4010, bufferPips: 30 });
    expect(levels).toEqual({ exitPrice: 4003, stopLoss: 4010 });
    expect(lossGuardShouldExit('SELL', 4002.9, 4003)).toBe(false);
    expect(lossGuardShouldExit('SELL', 4003.1, 4003)).toBe(true);
  });

  it('does not apply without an SL, with the SL inside the buffer, or on unknown symbols', () => {
    expect(lossGuardLevels({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, stopLoss: 0, bufferPips: 30 })).toBeNull();
    expect(lossGuardLevels({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, stopLoss: 3998, bufferPips: 30 })).toBeNull();
    expect(lossGuardLevels({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, stopLoss: 3997, bufferPips: 30 })).toBeNull();
    expect(lossGuardLevels({ side: 'BUY', symbol: 'US30', entryPrice: 40000, stopLoss: 39900, bufferPips: 30 })).toBeNull();
  });

  it('stands aside once the broker stop is at the exit level or better', () => {
    expect(lossGuardStopStillWide('BUY', 3990, 3997)).toBe(true);
    expect(lossGuardStopStillWide('BUY', 3997, 3997)).toBe(false);
    expect(lossGuardStopStillWide('BUY', 4000, 3997)).toBe(false);
    expect(lossGuardStopStillWide('SELL', 4010, 4003)).toBe(true);
    expect(lossGuardStopStillWide('SELL', 4000, 4003)).toBe(false);
  });

  describe('waiting to re-enter (BUY, exit 3997, SL 3990, 10 s)', () => {
    const t0 = new Date('2026-12-12T10:00:00Z');
    const at = (sec: number) => new Date(t0.getTime() + sec * 1000);
    const base = { side: 'BUY' as const, exitPrice: 3997, stopLoss: 3990, takeProfit: 4020, exitedAt: t0 };
    const settings = { reEntryDelaySec: 10 };

    it('waits while the price stays at or below the exit level', () => {
      expect(lossGuardWaitDecision(base, 3995, settings, at(30))).toMatchObject({ action: 'wait', backSince: null });
      expect(lossGuardWaitDecision(base, 3997, settings, at(30))).toMatchObject({ action: 'wait', backSince: null });
    });

    it('re-enters only after the price has stayed back above 3997 for the delay', () => {
      const first = lossGuardWaitDecision(base, 3997.5, settings, at(20));
      expect(first).toMatchObject({ action: 'wait', backSince: at(20) });
      expect(lossGuardWaitDecision({ ...base, backSince: at(20) }, 3997.6, settings, at(25))).toMatchObject({ action: 'wait', backSince: at(20) });
      expect(lossGuardWaitDecision({ ...base, backSince: at(20) }, 3997.8, settings, at(30))).toEqual({ action: 'reenter', ai: false });
    });

    it('a dip back to 3997 restarts the wait (whipsaw guard)', () => {
      expect(lossGuardWaitDecision({ ...base, backSince: at(20) }, 3996.9, settings, at(28))).toMatchObject({ action: 'wait', backSince: null });
    });

    it('never re-enters sooner than the delay after the exit', () => {
      expect(lossGuardWaitDecision({ ...base, backSince: at(0) }, 3998, settings, at(5))).toMatchObject({ action: 'wait', backSince: at(0) });
    });

    it('ends for good when the original SL or the TP is touched', () => {
      expect(lossGuardWaitDecision(base, 3990, settings, at(40))).toEqual({ action: 'complete', reason: 'stop_touched' });
      expect(lossGuardWaitDecision(base, 3989.5, settings, at(40))).toEqual({ action: 'complete', reason: 'stop_touched' });
      expect(lossGuardWaitDecision(base, 4020, settings, at(40))).toEqual({ action: 'complete', reason: 'target_touched' });
    });

    it('keeps going near the SL without touching it (no cycle cap)', () => {
      expect(lossGuardWaitDecision(base, 3990.1, settings, at(40))).toMatchObject({ action: 'wait', backSince: null });
    });
  });

  it('SELL waits for the ask to come back below the exit level', () => {
    const t0 = new Date('2026-12-12T10:00:00Z');
    const state = { side: 'SELL' as const, exitPrice: 4003, stopLoss: 4010, exitedAt: t0, backSince: t0 };
    expect(lossGuardWaitDecision(state, 4002.5, { reEntryDelaySec: 10 }, new Date(t0.getTime() + 15_000))).toEqual({ action: 'reenter', ai: false });
    expect(lossGuardWaitDecision(state, 4010, { reEntryDelaySec: 10 }, new Date(t0.getTime() + 15_000))).toEqual({ action: 'complete', reason: 'stop_touched' });
  });
});
