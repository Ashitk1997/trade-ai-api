import type { LossGuardSettings } from '../auto-trade/loss-guard.util';
import type { ReentrySlRow } from '../auto-trade/reentry-sl-by-symbol.util';

export type TelegramAccountProfitProtectSettings = {
  enabled: boolean;
  bookPct: number;
  /** First partial/full book when price retraces this % from peak (overrides 100−bookPct when set). */
  bookRetracePct?: number;
  /** Lots to close on first retrace book trigger (100 = full, 50 = half hold half). */
  bookVolumePct: number;
  /** Close all open lots when retrace from peak reaches this % (0 = off). */
  fullCloseRetracePct: number;
  /** Default points gate; ignored when minPeakMode is RISK_PCT. */
  minPeakPoints: number;
  /** POINTS = fixed MFE gate; RISK_PCT = % of entry→signal SL risk (Auto Trade style). */
  minPeakMode: 'POINTS' | 'RISK_PCT';
  /** Used when minPeakMode is RISK_PCT (e.g. 50 = 0.5R). */
  minRiskPct: number;
  reEntryEnabled: boolean;
  /** Re-entry market size = last booked close volume (else account lots). */
  reEntryUseLastBookVolume: boolean;
  /** General re-entry SL; `reEntrySlBySymbol` wins for the symbols it lists. */
  reEntrySlPoints: number;
  /** Re-entry SL per symbol, for profit-protection and AI re-entries. */
  reEntrySlBySymbol?: ReentrySlRow[];
  maxCycles: number;
  untilTpOnly: boolean;
  oppositeFilter: boolean;
  /** Partial close at signal TP1/TP2 (remainder uses peak protect + runner trail). */
  targetLadderEnabled: boolean;
  targetLadderTp1Pct: number;
  targetLadderTp2Pct: number;
  /** Early exit before the SL + re-entry. Works on its own: it does not need `enabled` (profit side). */
  lossGuard?: LossGuardSettings;
};

export type TelegramProfitProtectPhase = 'ACTIVE' | 'WATCH_REENTRY' | 'WATCH_LOSS_REENTRY' | 'COMPLETE';