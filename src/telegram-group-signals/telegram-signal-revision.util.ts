import type { StandardizedTelegramSignal } from './telegram-group-signal.types';

/** Stable key for one Telegram message within a chat (the owner is stored alongside). */
export function buildSourceMessageKey(groupId: string, messageId: number): string {
  return `tg:${String(groupId).trim()}:${Math.trunc(messageId)}`;
}

export type SignalSummary = {
  symbol: string;
  direction: 'BUY' | 'SELL';
  entryType: string;
  entryPrice: number | null;
  entryLow: number | null;
  entryHigh: number | null;
  stopLoss: number | null;
  targets: number[];
};

type SignalLike = Pick<StandardizedTelegramSignal, 'symbol' | 'direction' | 'entry' | 'stopLoss' | 'targets'>;

export function summarizeSignal(signal: SignalLike): SignalSummary {
  return {
    symbol: signal.symbol,
    direction: signal.direction as 'BUY' | 'SELL',
    entryType: signal.entry?.type ?? 'FIXED',
    entryPrice: signal.entry?.price ?? null,
    entryLow: signal.entry?.low ?? null,
    entryHigh: signal.entry?.high ?? null,
    stopLoss: signal.stopLoss ?? null,
    targets: [...(signal.targets ?? [])]
      .sort((a, b) => a.target - b.target)
      .map((row) => row.price),
  };
}

export type SignalChange = 'symbol' | 'direction' | 'entry' | 'stopLoss' | 'targets';

/** Fields that differ between two parsed versions of the same message. */
export function diffSignalSummaries(before: SignalSummary | undefined, after: SignalSummary | undefined): SignalChange[] {
  if (!before || !after) return [];
  const changes: SignalChange[] = [];
  if (before.symbol !== after.symbol) changes.push('symbol');
  if (before.direction !== after.direction) changes.push('direction');
  if (
    before.entryType !== after.entryType
    || !samePrice(before.entryPrice, after.entryPrice)
    || !samePrice(before.entryLow, after.entryLow)
    || !samePrice(before.entryHigh, after.entryHigh)
  ) {
    changes.push('entry');
  }
  if (!samePrice(before.stopLoss, after.stopLoss)) changes.push('stopLoss');
  if (
    before.targets.length !== after.targets.length
    || before.targets.some((price, index) => !samePrice(price, after.targets[index] ?? null))
  ) {
    changes.push('targets');
  }
  return changes;
}

export type EditClassification =
  /** The edit made a previously rejected message into a complete signal. */
  | 'became_signal'
  /** A parsed signal changed (SL/TP/entry/…). */
  | 'signal_modified'
  /** A parsed signal no longer parses (e.g. text replaced with "cancelled"). */
  | 'signal_invalidated'
  /** Text changed but the parsed signal did not. */
  | 'no_trading_change'
  /** Neither version is a signal. */
  | 'not_a_signal';

export function classifyEdit(input: {
  originalWasSignal: boolean;
  editedIsSignal: boolean;
  changes: SignalChange[];
}): EditClassification {
  if (!input.originalWasSignal && input.editedIsSignal) return 'became_signal';
  if (input.originalWasSignal && !input.editedIsSignal) return 'signal_invalidated';
  if (!input.originalWasSignal && !input.editedIsSignal) return 'not_a_signal';
  return input.changes.length > 0 ? 'signal_modified' : 'no_trading_change';
}

function samePrice(a: number | null | undefined, b: number | null | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  return Math.abs(a - b) < 1e-9;
}
