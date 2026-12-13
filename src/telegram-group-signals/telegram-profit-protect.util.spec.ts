import {
  TG_PROFIT_PROTECT_DEFAULTS,
  resolveTgMinPeakMfe,
  tgEligibleForRunnerTrail,
  tgExecToManagedPlan,
} from './telegram-profit-protect.util';
import type { TelegramSignalTradeExecution } from './schemas/telegram-ingested-signal.schema';

describe('TG profit protect util', () => {
  it('trial defaults match Phase 1', () => {
    expect(TG_PROFIT_PROTECT_DEFAULTS.bookPct).toBe(75);
    expect(TG_PROFIT_PROTECT_DEFAULTS.bookVolumePct).toBe(50);
    expect(TG_PROFIT_PROTECT_DEFAULTS.minPeakPoints).toBe(10);
    expect(TG_PROFIT_PROTECT_DEFAULTS.maxCycles).toBe(2);
    expect(TG_PROFIT_PROTECT_DEFAULTS.reEntrySlPoints).toBe(10);
  });

  const base: TelegramSignalTradeExecution = {
    accountId: {} as never,
    tradeTicket: 1001,
    tradePending: false,
    profitProtectPhase: 'ACTIVE',
    profitProtectPeakBooked: 2650.5,
  };

  it('min peak uses points unless RISK_PCT selected', () => {
    const settings = { ...TG_PROFIT_PROTECT_DEFAULTS, enabled: true, minPeakPoints: 15, minPeakMode: 'POINTS' as const };
    const plan = tgExecToManagedPlan({
      exec: {
        accountId: {} as never,
        tradeTicket: 1,
        tradePending: false,
        entryPrice: 100,
        currentStopLoss: 90,
      },
      direction: 'BUY',
      signalSl: 90,
    });
    expect(resolveTgMinPeakMfe(plan, settings, 90)).toBe(15);
    const riskSettings = { ...settings, minPeakMode: 'RISK_PCT' as const, minRiskPct: 50 };
    expect(resolveTgMinPeakMfe(plan, riskSettings, 90)).toBe(5);
  });

  it('runner trail only after partial book', () => {
    expect(tgEligibleForRunnerTrail(base)).toBe(true);
    expect(tgEligibleForRunnerTrail({ ...base, profitProtectPeakBooked: undefined })).toBe(false);
    expect(tgEligibleForRunnerTrail({ ...base, profitProtectPhase: 'WATCH_REENTRY' })).toBe(false);
    expect(tgEligibleForRunnerTrail({ ...base, tradeTicket: 0 })).toBe(false);
    expect(tgEligibleForRunnerTrail({ ...base, profitProtectPeakBooked: undefined, ladderTp1ClosedAt: new Date() })).toBe(true);
  });
});