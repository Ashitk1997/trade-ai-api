import { Bar, Strategy } from '../strategy/strategy.types';
import type { Trade } from './schemas';

/** What the paper engine and the alerts save about a trade whose strategy has its own exits (`partExits`). */
export type PartState = Pick<Trade, 'side' | 'barTime' | 'partsReadTo' | 'partsDue' | 'partExit'>;

export const PARTS = 3;

/**
 * Reads the candles that closed since the last look (at first: since the setup candle), up to `due`, the same way
 * backtest/simulate.ts does. Undefined when candle `due` has not arrived yet: ask again.
 */
export function readPartExits(strategy: Strategy, trade: PartState, candles: Bar[], due: number) {
  const bars = candles.filter((bar) => bar.time <= due);
  if (bars[bars.length - 1]?.time !== due) return undefined;
  const since = trade.partsReadTo ?? trade.barTime;
  const partsDue = [...(trade.partsDue ?? [])];
  let partExit = trade.partExit;
  for (let i = 0; i < bars.length && !partExit; i += 1) {
    if (bars[i].time <= since) continue;
    const exits = strategy.partExits!(bars, i, trade.side);
    partExit = exits.find(({ all }) => all)?.part;
    if (partExit) break;
    for (const { part } of exits) if (!partsDue.includes(part)) partsDue.push(part);
  }
  return { partsReadTo: due, partsDue, ...(partExit ? { partExit } : {}) };
}

/** Quantity sold in all once `parts` thirds are due. Whole lots only: what cannot be divided is sold with the rest. */
export function soldAfterParts(quantity: number, lotSize: number, parts: number): number {
  return Math.floor((Math.round(quantity / lotSize) * parts) / PARTS) * lotSize;
}

export const PART_LABEL: Record<string, string> = { CONVERSION: 'conversion line', BASE: 'base line', CLOUD: 'cloud' };
