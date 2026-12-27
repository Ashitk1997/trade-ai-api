import { ichimokuEntry, ichimokuExit, ichimokuLines, IchimokuLines, resolveIchimokuSettings } from '../../strategies/ichimoku-cloud.strategy';
import type { StrategyParams as IchimokuParams } from '../../strategies/strategy.types';
import { Bar, Strategy } from './strategy.types';

/** Candles read for a new setup: the cloud needs 52, the rest is for equal spans. */
const HISTORY = 250;
/**
 * No trade when the SL is further from the entry than this percent of the index (about 50 points of NIFTY). Backtest of
 * 2023 to 2026 on 15 minutes: about half the profit, but the largest fall was 4.5 times smaller.
 */
export const MAX_STOP_PERCENT = 0.2;
const round = (value: number) => Math.round(value * 100) / 100;

/** The forex Ichimoku Cloud rules (src/strategies/ichimoku-cloud.strategy.ts) on an index, bought as an ATM option. */
export function ichimokuCloud(params: IchimokuParams = {}): Strategy {
  const settings = resolveIchimokuSettings(params);
  /** A backtest asks for the exits of the same candles many times. */
  const known = new WeakMap<Bar[], IchimokuLines>();
  const linesOf = (candles: Bar[]) => {
    let lines = known.get(candles);
    if (!lines) known.set(candles, lines = ichimokuLines(candles, settings));
    return lines;
  };
  return {
    id: 'ICHIMOKU_CLOUD',
    name: 'Ichimoku Cloud',
    summary: 'Buys a CE when leading span A of the cloud crosses above span B, a PE when it crosses below, at the close of that candle. SL at the low (CE) or high (PE) of the candle before. The target is the opposite cross: it sells everything and opens the other side; with a target of your own, whichever comes first. No trade when the SL is further away than the chosen percent of the index (0.2% unless changed). 3:15 closes the day.',
    side: 'BOTH',
    configurable: true,
    oneAtATime: true,
    flips: true,
    defaultSlBuffer: 0,
    // 60-minute candles: seven a day.
    lookbackDays: 45,
    evaluate(closedBars, { slBufferPoints, tradeSide, maxStopPercent = MAX_STOP_PERCENT }) {
      const bars = closedBars.slice(-HISTORY);
      const last = bars.length - 1;
      const chosen = {
        ...settings,
        ...(tradeSide === undefined ? {} : { onlySide: tradeSide === 'BOTH' ? undefined : tradeSide }),
      };
      const setup = last > 0 ? ichimokuEntry(bars, ichimokuLines(bars, chosen), last, chosen) : null;
      if (!setup || setup.skipped) return null;
      const sign = setup.side === 'BUY' ? 1 : -1;
      const entry = bars[last].close;
      const stopLoss = round(setup.stopLoss - sign * slBufferPoints);
      if (maxStopPercent > 0 && Math.abs(entry - stopLoss) > (entry * maxStopPercent) / 100) return null;
      return {
        side: setup.side,
        entryType: 'MARKET',
        entry,
        stopLoss,
        barTime: bars[last].time,
      };
    },
    partExits: (candles, i, side) => (ichimokuExit(linesOf(candles), i, side) ? [{ part: 'CLOUD', all: true }] : []),
  };
}

export const ICHIMOKU_CLOUD = ichimokuCloud();
