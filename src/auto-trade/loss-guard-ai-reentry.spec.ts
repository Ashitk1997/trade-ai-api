import {
  lossGuardReentryBookVolume,
  lossGuardReentryShouldBook,
  lossGuardWaitDecision,
  lossGuardWantsAiScore,
  normalizeLossGuard,
  type LossGuardWaitState,
} from './loss-guard.util';
import { fusionScoresBySymbol, fusionSymbolKey } from '../fusion-agent/direction/fusion-direction.util';

const t0 = new Date('2026-12-13T10:00:00Z');
const later = (sec: number) => new Date(t0.getTime() + sec * 1000);

// BUY 4000, SL 3990, X 3997 on XAUUSD (nudge 1.0).
const base: LossGuardWaitState = {
  side: 'BUY',
  symbol: 'XAUUSD',
  exitPrice: 3997,
  stopLoss: 3990,
  exitedAt: t0,
  backSince: null,
};
const settings = normalizeLossGuard({ enabled: true, reEntryDelaySec: 10, aiReentry: true, aiReentrySlPoints: 5, aiReentryMinScore: 5 });

describe('loss guard settings', () => {
  it('AI re-entry is off unless turned on, with 5 pt SL and score 5 by default', () => {
    const off = normalizeLossGuard({ enabled: true });
    expect(off.aiReentry).toBe(false);
    expect(off.aiReentrySlPoints).toBe(5);
    expect(off.aiReentryMinScore).toBe(5);
  });
});

describe('re-entry profit book', () => {
  it('re-entry 3997.5, peak 4002.5, 50% → books at 4000 or below while in profit', () => {
    const at = (mark: number) =>
      lossGuardReentryShouldBook({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 3997.5, peak: 4002.5, mark, retracePct: 50 });
    expect(at(4001)).toBe(false);
    expect(at(4000)).toBe(true);
    expect(at(3998)).toBe(true);
    expect(at(3997.4)).toBe(false); // back in loss: the loss guard handles it
  });

  it('books even after a small move (2 points), but not a sub-nudge wiggle', () => {
    expect(lossGuardReentryShouldBook({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, peak: 4002, mark: 4001, retracePct: 50 })).toBe(true);
    expect(lossGuardReentryShouldBook({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, peak: 4000.5, mark: 4000.2, retracePct: 50 })).toBe(false);
  });

  it('does not book the same peak twice; SELL mirrors', () => {
    expect(lossGuardReentryShouldBook({ side: 'BUY', symbol: 'XAUUSD', entryPrice: 4000, peak: 4004, mark: 4002, retracePct: 50, bookedPeak: 4004 })).toBe(false);
    expect(lossGuardReentryShouldBook({ side: 'SELL', symbol: 'XAUUSD', entryPrice: 4000, peak: 3995, mark: 3997.5, retracePct: 50 })).toBe(true);
  });

  it('0.01 lot closes in full, larger positions book half', () => {
    expect(lossGuardReentryBookVolume(0.01, 50)).toBe(0);
    expect(lossGuardReentryBookVolume(0.02, 50)).toBe(0.01);
    expect(lossGuardReentryBookVolume(0.1, 50)).toBe(0.05);
    expect(lossGuardReentryBookVolume(0.03, 50)).toBe(0.02);
  });
});

describe('wait after a full profit book (re-enter past the peak)', () => {
  const state = { ...base, reentryLevel: 4002.5 };

  it('does not re-enter between X and the peak', () => {
    const d = lossGuardWaitDecision(state, 4001, settings, later(60));
    expect(d).toMatchObject({ action: 'wait', reentryLevel: 4002.5, backSince: null });
  });

  it('re-enters once past the peak for the delay', () => {
    const first = lossGuardWaitDecision(state, 4003, settings, later(60));
    expect(first).toMatchObject({ action: 'wait', backSince: later(60) });
    const next = lossGuardWaitDecision({ ...state, backSince: later(60) }, 4003, settings, later(71));
    expect(next).toEqual({ action: 'reenter', ai: false });
  });

  it('a fall back below X returns to the usual "back past X" rule', () => {
    const d = lossGuardWaitDecision(state, 3996, settings, later(60));
    expect(d).toMatchObject({ action: 'wait', reentryLevel: null });
  });
});

describe('AI re-entry between the SL and X', () => {
  it('only asks for a score below X with the SL untouched', () => {
    expect(lossGuardWantsAiScore(base, 3994, settings)).toBe(true);
    expect(lossGuardWantsAiScore(base, 3998, settings)).toBe(false);
    expect(lossGuardWantsAiScore(base, 3990, settings)).toBe(false);
    expect(lossGuardWantsAiScore(base, 3994, { aiReentry: false })).toBe(false);
  });

  it('re-enters with a 5 pt SL when Fusion agrees and the price bounced 1 point off its low', () => {
    const d = lossGuardWaitDecision({ ...base, worstSinceExit: 3992 }, 3993.5, settings, later(30), 6.2);
    expect(d).toEqual({ action: 'reenter', ai: true, stopLoss: 3988.5, score: 6.2 });
  });

  it('waits when Fusion is weak, points the other way, or is missing', () => {
    for (const score of [4.9, -7, null]) {
      const d = lossGuardWaitDecision({ ...base, worstSinceExit: 3992 }, 3993.5, settings, later(30), score);
      expect(d.action).toBe('wait');
    }
  });

  it('waits while the price is still falling (no bounce) and tracks the low', () => {
    const d = lossGuardWaitDecision({ ...base, worstSinceExit: 3993 }, 3992.2, settings, later(30), 8);
    expect(d).toMatchObject({ action: 'wait', worstSinceExit: 3992.2 });
  });

  it('waits for the re-entry delay after the exit', () => {
    const d = lossGuardWaitDecision({ ...base, worstSinceExit: 3992 }, 3993.5, settings, later(5), 8);
    expect(d.action).toBe('wait');
  });

  it('never fires when AI re-entry is off', () => {
    const off = { ...settings, aiReentry: false };
    const d = lossGuardWaitDecision({ ...base, worstSinceExit: 3992 }, 3993.5, off, later(30), 9);
    expect(d.action).toBe('wait');
  });

  it('touching the original SL still ends the cycle', () => {
    expect(lossGuardWaitDecision(base, 3990, settings, later(30), 9)).toEqual({ action: 'complete', reason: 'stop_touched' });
  });

  it('SELL mirrors: Fusion ≤ −5, bounce down, SL above', () => {
    const sell: LossGuardWaitState = { side: 'SELL', symbol: 'XAUUSD', exitPrice: 4003, stopLoss: 4010, exitedAt: t0, worstSinceExit: 4008 };
    const d = lossGuardWaitDecision(sell, 4006.5, settings, later(30), -5.5);
    expect(d).toEqual({ action: 'reenter', ai: true, stopLoss: 4011.5, score: -5.5 });
  });
});

describe('fusion direction', () => {
  it('maps broker symbols to one key', () => {
    expect(fusionSymbolKey('XAUUSDm')).toBe('XAUUSD');
    expect(fusionSymbolKey('xauusd.r')).toBe('XAUUSD');
    expect(fusionSymbolKey('GOLD#')).toBe('XAUUSD');
    expect(fusionSymbolKey('EURUSD')).toBe('EURUSD');
    expect(fusionSymbolKey('US30')).toBe('US30');
  });

  it('averages the timeframes of a symbol', () => {
    const scores = fusionScoresBySymbol([
      { symbol: 'XAUUSD', finalScore: 8 },
      { symbol: 'XAUUSD', finalScore: 4 },
      { symbol: 'EURUSD', finalScore: -3 },
      { symbol: 'EURUSD', finalScore: Number.NaN },
    ]);
    expect(scores.get('XAUUSD')).toBe(6);
    expect(scores.get('EURUSD')).toBe(-3);
  });
});
