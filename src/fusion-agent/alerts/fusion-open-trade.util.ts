import { protectionActive } from '../../telegram-group-signals/telegram-profit-protect.util';
import type { TelegramAutoTradeTarget } from '../../telegram-group-signals/telegram-auto-trade-targets.util';
import { fusionMessageId } from './fusion-mt5.util';

export type EarlierFusionAlert = {
  _id: unknown;
  mt5TradeExecutions?: { accountId: unknown; tradeTicket: number; profitProtectPhase?: string }[];
};

export type LiveOrder = { ticket: number; comment?: string };

/**
 * Is a trade of these earlier alerts (same symbol and side) still running on this account?
 * - waiting for an automatic re-entry counts: the monitor may open that trade again at any moment;
 * - otherwise the broker decides, by ticket, or by order comment when the ticket was never stored.
 */
export function hasRunningFusionTrade(
  target: TelegramAutoTradeTarget,
  earlier: EarlierFusionAlert[],
  live: LiveOrder[],
): boolean {
  const executions = earlier
    .flatMap((a) => a.mt5TradeExecutions ?? [])
    .filter((e) => String(e.accountId) === target.accountId);
  if (
    protectionActive(target.profitProtect)
    && executions.some((e) => e.profitProtectPhase === 'WATCH_REENTRY' || e.profitProtectPhase === 'WATCH_LOSS_REENTRY')
  ) {
    return true;
  }
  const tickets = new Set(executions.map((e) => e.tradeTicket));
  const comments = new Set(earlier.map((a) => `TG-${fusionMessageId(String(a._id))}`));
  return live.some((o) => tickets.has(o.ticket) || (o.comment != null && comments.has(o.comment.trim())));
}
