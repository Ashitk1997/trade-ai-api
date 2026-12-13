import type { SignalChange } from './telegram-signal-revision.util';
import { resolveBrokerTakeProfit, type TelegramSignalTradeLevels } from './telegram-signal-order.util';

/** Only these edits may ever touch an open position. Symbol, side or entry edits never do. */
const APPLICABLE: ReadonlySet<SignalChange> = new Set(['stopLoss', 'targets']);

export function editIsApplicable(changes: SignalChange[]): boolean {
  return changes.length > 0 && changes.every((change) => APPLICABLE.has(change));
}

export type EditApplyPosition = {
  side: 'BUY' | 'SELL';
  /** Current broker SL / TP; 0 or undefined means none. */
  stopLoss?: number;
  takeProfit?: number;
  bid: number;
  ask: number;
};

export type EditApplyPlan = {
  /** Values to send. Undefined means leave that level unchanged. */
  stopLoss?: number;
  takeProfit?: number;
  skipped: string[];
};

const EPS = 1e-9;
const same = (a: number | undefined, b: number | undefined) =>
  a !== undefined && b !== undefined && Math.abs(a - b) < 1e-6;

/**
 * Decide what an edited Telegram signal may change on one open position. Conservative by design:
 *
 * - Stop loss: applied only if it REDUCES risk (BUY: higher than the current SL; SELL: lower) and is
 *   still on the correct side of the market. A widened SL is never applied.
 * - Take profit: applied only if the position still carries the TP this signal originally set
 *   (so trailing setups without TP, profit-protect changes and manual edits are left alone), and the
 *   new TP is on the correct side of the market.
 * - Smart Order rows use the customer's own SL/TP points, so signal edits never touch them.
 */
export function planEditApplication(input: {
  changes: SignalChange[];
  original: TelegramSignalTradeLevels;
  edited: TelegramSignalTradeLevels;
  position: EditApplyPosition;
  smartOrder: boolean;
}): EditApplyPlan {
  const { changes, original, edited, position } = input;
  const skipped: string[] = [];
  if (input.smartOrder) return { skipped: ['Smart Order levels come from your settings, not the signal.'] };
  if (!editIsApplicable(changes)) return { skipped: ['Only stop-loss and target edits are applied.'] };
  if (!(position.bid > 0) || !(position.ask > 0)) return { skipped: ['No live price to validate the change.'] };

  const plan: EditApplyPlan = { skipped };
  const buy = position.side === 'BUY';

  if (changes.includes('stopLoss')) {
    const next = edited.stopLoss ?? undefined;
    const current = position.stopLoss && position.stopLoss > 0 ? position.stopLoss : undefined;
    if (!(next && next > 0)) {
      skipped.push('The edit removed the stop loss; the current stop is kept.');
    } else if (current !== undefined && (buy ? next <= current + EPS : next >= current - EPS)) {
      skipped.push(`New stop ${next} would widen or not change the current stop ${current}; not applied.`);
    } else if (buy ? next >= position.bid : next <= position.ask) {
      skipped.push(`Price is already beyond the new stop ${next}; not applied.`);
    } else {
      plan.stopLoss = next;
    }
  }

  if (changes.includes('targets')) {
    const before = resolveBrokerTakeProfit(original);
    const next = resolveBrokerTakeProfit(edited);
    const current = position.takeProfit && position.takeProfit > 0 ? position.takeProfit : undefined;
    if (current === undefined) {
      skipped.push('This position has no broker take profit (trailing or managed); TP not changed.');
    } else if (!same(current, before)) {
      skipped.push('The take profit was changed after the order was placed; TP not changed.');
    } else if (!(next && next > 0) || same(next, current)) {
      skipped.push('The edit did not give a new final target; TP not changed.');
    } else if (buy ? next <= position.ask : next >= position.bid) {
      skipped.push(`Price is already beyond the new target ${next}; TP not changed.`);
    } else {
      plan.takeProfit = next;
    }
  }
  return plan;
}
