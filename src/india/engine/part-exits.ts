import { Bar, PartExit, Strategy } from '../strategy/strategy.types';
import type { Trade } from './schemas';

/** What the paper engine and the alerts save about a trade whose strategy has its own exits (`partExits`). */
export type PartState = Pick<Trade, 'side' | 'barTime' | 'quantity' | 'lotSize' | 'partsReadTo' | 'partsDue' | 'partsBroken' | 'partExit'>
  & { lots?: number };

/** Sold in at most three parts, whole lots each: 1 lot leaves at once, 2 lots one by one, more in thirds. */
const MAX_PARTS = 3;
export const partsOf = (lots: number) => Math.min(MAX_PARTS, Math.max(1, lots));

/**
 * What one closed candle sells. A line sells one part when a candle closes beyond it, and again only after a candle
 * closed back on its good side, so the next part leaves at whichever line breaks next. `broken`: the lines the candle
 * before was beyond. `last`: that line sells everything left, because it is the last part or the cloud.
 */
export function readCandle(exits: PartExit[], broken: string[], sold: number, parts: number): { due: string[]; broken: string[]; last?: string } {
  const now = exits.map(({ part }) => part);
  const all = exits.find((exit) => exit.all);
  if (all) return { due: [], broken: now, last: all.part };
  const fresh = now.filter((part) => !broken.includes(part));
  const room = parts - 1 - sold;
  if (fresh.length > room) return { due: [], broken: now, last: fresh[Math.max(0, room)] };
  return { due: fresh, broken: now };
}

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
  // Trades opened before partsBroken existed: every line that sold.
  let broken = trade.partsBroken ?? partsDue;
  const lots = trade.quantity && trade.lotSize ? Math.round(trade.quantity / trade.lotSize) : trade.lots ?? MAX_PARTS;
  for (let i = 0; i < bars.length && !partExit; i += 1) {
    if (bars[i].time <= since) continue;
    const read = readCandle(strategy.partExits!(bars, i, trade.side), broken, partsDue.length, partsOf(lots));
    broken = read.broken;
    partExit = read.last;
    partsDue.push(...read.due);
  }
  return { partsReadTo: due, partsDue, partsBroken: broken, ...(partExit ? { partExit } : {}) };
}

/** Quantity sold in all once `parts` parts are due. Whole lots only: what cannot be divided is sold with the rest. */
export function soldAfterParts(quantity: number, lotSize: number, parts: number): number {
  const lots = Math.round(quantity / lotSize);
  return Math.floor((lots * parts) / partsOf(lots)) * lotSize;
}

/** Lots that part number `index` (from 0) sells. */
export const lotsOfPart = (lots: number, index: number) => soldAfterParts(lots, 1, index + 1) - soldAfterParts(lots, 1, index);

/** Average exit price of `lots`: each part sold so far at its own price, the rest at `exit`. */
export function averageExit(lots: number, sold: number[], exit: number): number {
  const value = sold.reduce((sum, price, i) => sum + price * lotsOfPart(lots, i), 0);
  return (value + exit * (lots - soldAfterParts(lots, 1, sold.length))) / lots;
}

export const PART_LABEL: Record<string, string> = { CONVERSION: 'conversion line', BASE: 'base line', CLOUD: 'cloud' };
