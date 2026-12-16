import { roundPrice } from '../auto-trade/auto-trade-risk.util';
import type { BrokerAccountService } from './broker-account.service';
import { MetaRpcUnknownOutcomeError } from './metarpc.types';

/**
 * Stop loss of automatic re-entries (Telegram, Fusion, manual and auto-trade).
 *
 * "SL 5 points" means 5 points from the price the broker really filled. A BUY fills at the ask and is stopped at
 * the bid (SELL the other way round), so a stop measured from the pre-order quote was off by the spread and the
 * slippage. Here the order goes out with a stop based on the expected fill; then the live position is read back
 * and its stop corrected. A re-entry that ends up with no stop at all is closed.
 */

/** `points`: distance from the fill. `price`: a fixed level (the original SL). */
export type ReentryStop = { points: number } | { price: number };

type Side = 'BUY' | 'SELL';
type StopBrokers = Pick<BrokerAccountService, 'listOpenPositions' | 'modifyOrder' | 'closePosition'>;
type OrderBrokers = StopBrokers & Pick<BrokerAccountService, 'symbolQuote' | 'placeOrder' | 'recoverOrderByComment'>;

export type EnforcedStop = {
  /**
   * ok: the broker shows the wanted stop. kept: it refused the correction, the stop sent with the order stays.
   * unseen: position not in the list (may already be closed). closed: no stop could be set, so it was closed.
   * unprotected: no stop, and the close failed too.
   */
  status: 'ok' | 'kept' | 'unseen' | 'closed' | 'unprotected';
  entryPrice?: number;
  stopLoss?: number;
  error?: string;
};

export type ReentryResult =
  | { status: 'blocked'; reason: string }
  | { status: 'placed'; ticket: number; entryPrice: number; stopLoss: number; stop: EnforcedStop };

function stopFrom(symbol: string, side: Side, entry: number, stop: ReentryStop): number {
  if ('price' in stop) return stop.price;
  return roundPrice(symbol, side === 'BUY' ? entry - stop.points : entry + stop.points);
}

/**
 * Expected fill and stop for a market re-entry now, or why it must wait. The trade starts one spread into its
 * stop distance; under two spreads it would be stopped out by normal price noise, or the broker refuses the stop.
 */
export function planReentryStop(
  symbol: string,
  side: Side,
  quote: { bid: number; ask: number },
  stop: ReentryStop,
): { entryPrice: number; stopLoss: number } | { blocked: string } {
  const { bid, ask } = quote;
  if (!(bid > 0) || !(ask >= bid)) return { blocked: 'No valid bid/ask price.' };
  const entryPrice = side === 'BUY' ? ask : bid;
  if ('points' in stop) {
    const spread = ask - bid;
    if (!(stop.points > 0) || stop.points + 1e-9 < spread * 2) {
      return {
        blocked: `Re-entry SL of ${stop.points} points is too small for ${symbol}: the spread is ${roundPrice(symbol, spread)} now, so at least ${roundPrice(symbol, spread * 2)} is needed.`,
      };
    }
  }
  const stopLoss = stopFrom(symbol, side, entryPrice, stop);
  if (!(stopLoss > 0) || (side === 'BUY' ? stopLoss >= bid : stopLoss <= ask)) {
    return { blocked: `The SL ${stopLoss} is already on the wrong side of the price.` };
  }
  return { entryPrice, stopLoss };
}

/** Read the new position back until the broker shows the wanted stop, correcting it when it differs. Never throws. */
export async function enforceReentryStop(
  brokers: StopBrokers,
  ownerId: string,
  accountId: string,
  input: { ticket: number; symbol: string; side: Side; stop: ReentryStop; takeProfit?: number },
  delaysMs: readonly number[] = [0, 300, 700, 1500],
): Promise<EnforcedStop> {
  let seen: { entryPrice: number; stopLoss?: number; volume: number } | undefined;
  let error: string | undefined;
  for (const [attempt, delay] of delaysMs.entries()) {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      const snap = await brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false, fresh: true });
      const pos = snap.positions.find((p) => p.ticket === input.ticket);
      if (!pos) {
        // Seen before and gone now: closed (stop hit or by hand).
        if (seen) return { status: 'unseen', entryPrice: seen.entryPrice, stopLoss: seen.stopLoss };
        continue;
      }
      const live = pos.stopLoss && pos.stopLoss > 0 ? pos.stopLoss : undefined;
      seen = { entryPrice: pos.priceOpen, stopLoss: live, volume: pos.volume };
      const want = stopFrom(input.symbol, input.side, pos.priceOpen, input.stop);
      if (live !== undefined && roundPrice(input.symbol, live) === roundPrice(input.symbol, want)) {
        return { status: 'ok', entryPrice: pos.priceOpen, stopLoss: live };
      }
      if (attempt === delaysMs.length - 1) break;
      // Send the TP as well, so changing the stop can never clear it.
      const takeProfit = pos.takeProfit && pos.takeProfit > 0 ? pos.takeProfit : input.takeProfit;
      await brokers.modifyOrder(ownerId, accountId, { ticket: input.ticket, stopLoss: want, takeProfit });
    } catch (e) {
      error = (e instanceof Error ? e.message : String(e)).slice(0, 160);
    }
  }
  if (!seen) return { status: 'unseen', error };
  if (seen.stopLoss !== undefined) {
    return { status: 'kept', entryPrice: seen.entryPrice, stopLoss: seen.stopLoss, error };
  }
  try {
    await brokers.closePosition(ownerId, accountId, { ticket: input.ticket, volume: 0, slippage: 30 });
    return { status: 'closed', entryPrice: seen.entryPrice, error };
  } catch (e) {
    return { status: 'unprotected', entryPrice: seen.entryPrice, error: (e instanceof Error ? e.message : String(e)).slice(0, 160) };
  }
}

/**
 * Market re-entry with an enforced stop. Throws only when no order is known to exist (rejected, or unconfirmed
 * and not found at the broker); after that the result always carries the ticket.
 */
export async function placeReentryOrder(
  brokers: OrderBrokers,
  ownerId: string,
  accountId: string,
  input: { symbol: string; side: Side; volume: number; stop: ReentryStop; takeProfit?: number; comment?: string },
): Promise<ReentryResult> {
  const { symbol, side, volume, stop, takeProfit, comment } = input;
  const plan = planReentryStop(symbol, side, await brokers.symbolQuote(ownerId, accountId, symbol), stop);
  if ('blocked' in plan) return { status: 'blocked', reason: plan.blocked };

  let ticket: number | undefined;
  let fill: number | undefined;
  try {
    const placed = await brokers.placeOrder(ownerId, accountId, {
      symbol,
      orderType: side === 'BUY' ? 'MARKET_BUY' : 'MARKET_SELL',
      side,
      volume,
      stopLoss: plan.stopLoss,
      takeProfit,
      comment,
    });
    ticket = placed.execution.order ?? undefined;
    fill = placed.execution.price;
  } catch (error) {
    if (!(error instanceof MetaRpcUnknownOutcomeError) || !comment) throw error;
    // Never resend: look for the order the broker may have created.
    ticket = (await brokers.recoverOrderByComment(ownerId, accountId, { comment, symbol, side, volume }))?.ticket;
    if (ticket === undefined) throw error;
  }
  // Accepted without a ticket: an order may exist, so callers must treat it as unconfirmed, not as rejected.
  if (ticket === undefined) throw new MetaRpcUnknownOutcomeError('/OrderSend');

  const enforced = await enforceReentryStop(brokers, ownerId, accountId, { ticket, symbol, side, stop, takeProfit });
  return {
    status: 'placed',
    ticket,
    entryPrice: enforced.entryPrice ?? (fill && fill > 0 ? fill : plan.entryPrice),
    stopLoss: enforced.stopLoss ?? plan.stopLoss,
    stop: enforced,
  };
}

/** Owner message when a re-entry has no stop; undefined when the stop is in place. */
export function reentryStopProblem(stop: EnforcedStop): string | undefined {
  if (stop.status === 'closed') return 'The broker did not accept a stop loss for the re-entry, so it was closed at once.';
  if (stop.status === 'unprotected') return 'The re-entry has NO stop loss and could not be closed. Set an SL or close it in MT5 now.';
  return undefined;
}
