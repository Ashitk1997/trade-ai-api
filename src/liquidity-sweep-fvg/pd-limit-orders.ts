import type { LsfEngineResult, LsfSide, LsfSignal } from './core';

/** Bumped when the strategy logic changes; sessions saved before it are disabled once for review. */
export const PD_SWEEP_FVG_LOGIC_VERSION = 4;
export const PD_LIMIT_RECORDS_MAX = 50;
/** A CREATED/UNKNOWN order is looked up by comment for this long; it is never re-sent. */
export const PD_LIMIT_RECOVERY_WINDOW_SEC = 15 * 60;

export type PdLimitStatus = 'CREATED' | 'PENDING' | 'FILLED' | 'CANCELLED' | 'EXPIRED' | 'REJECTED' | 'UNKNOWN';

export interface PdLimitOrderRecord {
  signalId: string;
  side: LsfSide;
  dayKey: string;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  volume: number;
  mode: 'LIVE' | 'PAPER';
  status: PdLimitStatus;
  /** Unique MT5 comment (≤ 31 chars), used to recover an order whose send outcome is unknown. */
  comment: string;
  ticket?: number;
  /** Close time of the candle that created the setup (unix sec). */
  createdAt: number;
  /** Safety deadline for the broker order (unix sec). */
  expiresAt: number;
  sentAt?: number;
  updatedAt: number;
  reason?: string;
  fillPrice?: number;
  exit?: 'TP' | 'SL';
  exitPrice?: number;
  points?: number;
  /** When the stop was moved to entry (+1R reached); the original stop stays in stopLoss. */
  breakEvenAt?: number;
  breakEvenPrice?: number;
  /** SL trail: the price where half is closed; its tries, and whether that part is over. */
  stepTarget?: number;
  stepTries?: number;
  stepDone?: boolean;
  /** When the fill was first seen, broker server time. */
  filledAt?: number;
}

/** Signals of the breakout strategy carry their own id prefix (see the engine). */
export function isBreakoutSignalId(signalId: string): boolean {
  return signalId.startsWith('BRKFVG:');
}

export function pdLimitComment(signal: Pick<LsfSignal, 'side' | 'createdAt' | 'sequence'> & { signalId?: string }): string {
  return `${isBreakoutSignalId(signal.signalId ?? '') ? 'PDB' : 'LSF'}-${signal.side === 'BUY' ? 'B' : 'S'}-${signal.createdAt}-${signal.sequence}`;
}

export type PdLimitAction =
  | { kind: 'PLACE'; signal: LsfSignal; mode: 'LIVE' | 'PAPER'; comment: string; expiresAt: number }
  | { kind: 'CANCEL'; signalId: string; status: 'CANCELLED' | 'EXPIRED'; reason: string }
  | { kind: 'UPDATE'; signalId: string; patch: Partial<PdLimitOrderRecord>; message?: string };

/**
 * Decides what to do with broker (LIVE) or simulated (PAPER) limit orders from a fresh engine replay.
 * Pure: the runner performs the actions. Rules:
 *  - a PENDING engine signal without a record → PLACE (exactly once per signalId; never re-sent)
 *  - LIVE pending order whose signal was cancelled/expired by the engine, or past its deadline → CANCEL
 *  - PAPER records follow the engine's simulated fill, TP/SL, cancel and expiry
 */
export function planPdLimitActions(input: {
  engine: LsfEngineResult;
  records: PdLimitOrderRecord[];
  nowSec: number;
  mode: 'LIVE' | 'PAPER';
  periodSec: number;
  expiryCandles: number;
  /** Which strategy runs now; pending orders left by the other one are cancelled. Omit to skip that check. */
  breakout?: boolean;
}): PdLimitAction[] {
  const { engine, records, nowSec, mode } = input;
  const bySignal = new Map(engine.signals.map((signal) => [signal.signalId, signal]));
  const known = new Set(records.map((record) => record.signalId));
  const actions: PdLimitAction[] = [];

  for (const signal of engine.signals) {
    if (signal.order.status !== 'PENDING' || known.has(signal.signalId)) continue;
    actions.push({
      kind: 'PLACE',
      signal,
      mode,
      comment: pdLimitComment(signal),
      expiresAt: signal.createdAt + input.expiryCandles * input.periodSec,
    });
  }

  for (const record of records) {
    const signal = bySignal.get(record.signalId);
    if (record.mode === 'LIVE') {
      if (record.status !== 'PENDING') continue;
      if (input.breakout !== undefined && isBreakoutSignalId(record.signalId) !== input.breakout) {
        actions.push({ kind: 'CANCEL', signalId: record.signalId, status: 'CANCELLED', reason: 'strategy changed' });
        continue;
      }
      const engineStatus = signal?.order.status;
      if (engineStatus === 'CANCELLED' || engineStatus === 'EXPIRED') {
        actions.push({
          kind: 'CANCEL',
          signalId: record.signalId,
          status: engineStatus,
          reason: signal?.order.reason ?? 'setup ended',
        });
      } else if (nowSec >= record.expiresAt) {
        actions.push({ kind: 'CANCEL', signalId: record.signalId, status: 'EXPIRED', reason: 'pending order deadline passed' });
      }
      continue;
    }

    // PAPER: mirror the engine simulation.
    if (!signal) continue;
    if (record.status === 'PENDING') {
      if (signal.order.status === 'FILLED') {
        actions.push({
          kind: 'UPDATE',
          signalId: record.signalId,
          patch: { status: 'FILLED', fillPrice: signal.order.fillPrice },
          message: `Paper ${record.side} limit filled @ ${signal.order.fillPrice}`,
        });
      } else if (signal.order.status === 'CANCELLED' || signal.order.status === 'EXPIRED') {
        actions.push({
          kind: 'UPDATE',
          signalId: record.signalId,
          patch: { status: signal.order.status, reason: signal.order.reason },
          message: `Paper ${record.side} limit ${signal.order.status.toLowerCase()}: ${signal.order.reason ?? ''}`,
        });
      }
    }
    const effectiveStatus = record.status === 'PENDING' && signal.order.status === 'FILLED' ? 'FILLED' : record.status;
    const trade = signal.trade;
    if (effectiveStatus === 'FILLED' && !record.exit && record.breakEvenAt === undefined && signal.breakEvenAt !== undefined) {
      actions.push({
        kind: 'UPDATE',
        signalId: record.signalId,
        patch: { breakEvenAt: signal.breakEvenAt, breakEvenPrice: signal.entry },
        message: `Paper ${record.side} SL moved to entry ${signal.entry} (break-even level reached)`,
      });
    }
    if (effectiveStatus === 'FILLED' && !record.exit && trade && (trade.exit === 'TP' || trade.exit === 'SL')) {
      actions.push({
        kind: 'UPDATE',
        signalId: record.signalId,
        patch: { status: 'FILLED', fillPrice: signal.order.fillPrice, exit: trade.exit, exitPrice: trade.exitPrice, points: trade.points },
        message: `Paper ${record.side} closed at ${trade.breakEven ? 'break-even SL' : trade.exit} @ ${trade.exitPrice} (${trade.points} pts)`,
      });
    }
  }
  return actions;
}

/** Applies a broker snapshot to LIVE pending records: gone from pending = filled (position) or cancelled. */
export function syncLiveRecordsWithBroker(
  records: PdLimitOrderRecord[],
  broker: { pendingTickets: Set<number>; positionTickets: Set<number> },
  engine: LsfEngineResult,
  nowSec: number,
): Array<{ record: PdLimitOrderRecord; message: string }> {
  const changes: Array<{ record: PdLimitOrderRecord; message: string }> = [];
  const bySignal = new Map(engine.signals.map((signal) => [signal.signalId, signal]));
  for (const record of records) {
    if (record.mode !== 'LIVE' || record.status !== 'PENDING' || record.ticket === undefined) continue;
    if (broker.pendingTickets.has(record.ticket)) continue;
    if (broker.positionTickets.has(record.ticket) || bySignal.get(record.signalId)?.order.status === 'FILLED') {
      record.status = 'FILLED';
      record.filledAt = nowSec;
      record.updatedAt = nowSec;
      changes.push({ record, message: `${record.side} limit ${record.ticket} filled at the broker` });
    } else {
      record.status = 'CANCELLED';
      record.reason = 'removed at the broker';
      record.updatedAt = nowSec;
      changes.push({ record, message: `${record.side} limit ${record.ticket} is no longer at the broker (cancelled)` });
    }
  }
  return changes;
}

/** Normalizes a lot to the broker's min/max/step. */
export function normalizeVolume(volume: number, spec?: { volumeMin: number; volumeMax: number; volumeStep: number }): number {
  const min = spec?.volumeMin && spec.volumeMin > 0 ? spec.volumeMin : 0.01;
  const max = spec?.volumeMax && spec.volumeMax >= min ? spec.volumeMax : 100;
  const step = spec?.volumeStep && spec.volumeStep > 0 ? spec.volumeStep : 0.01;
  const stepped = Math.floor((volume + 1e-9) / step) * step;
  const bounded = Math.min(max, Math.max(min, stepped));
  return Math.round(bounded * 100) / 100;
}

/** A limit must be on the passive side of the market: BUY below ask, SELL above bid. */
export function limitPriceValid(side: LsfSide, entry: number, tick: { bid: number; ask: number }): boolean {
  return side === 'BUY' ? tick.ask > entry : tick.bid < entry;
}
