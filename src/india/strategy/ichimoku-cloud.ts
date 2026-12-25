import { ichimokuEntry, ichimokuExit, ichimokuLines, IchimokuLines, resolveIchimokuSettings } from '../../strategies/ichimoku-cloud.strategy';
import type { StrategyParams as IchimokuParams } from '../../strategies/strategy.types';
import { Bar, Strategy } from './strategy.types';

/** Candles read for a new setup: the cloud needs 52, the rest is for equal spans. */
const HISTORY = 250;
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
    summary: 'Buys a CE when leading span A of the cloud crosses above span B, a PE when it crosses below, at the close of that candle. SL at the low (CE) or high (PE) of the candle before. The target is the opposite cross: it sells everything and opens the other side. 3:15 closes the day.',
    side: 'BOTH',
    configurable: true,
    oneAtATime: true,
    flips: true,
    defaultSlBuffer: 0,
    // 60-minute candles: seven a day.
    lookbackDays: 45,
    evaluate(closedBars, { slBufferPoints, tradeSide }) {
      const bars = closedBars.slice(-HISTORY);
      const last = bars.length - 1;
      const chosen = {
        ...settings,
        ...(tradeSide === undefined ? {} : { onlySide: tradeSide === 'BOTH' ? undefined : tradeSide }),
      };
      const setup = last > 0 ? ichimokuEntry(bars, ichimokuLines(bars, chosen), last, chosen) : null;
      if (!setup || setup.skipped) return null;
      const sign = setup.side === 'BUY' ? 1 : -1;
      return {
        side: setup.side,
        entryType: 'MARKET',
        entry: bars[last].close,
        stopLoss: round(setup.stopLoss - sign * slBufferPoints),
        barTime: bars[last].time,
      };
    },
    partExits: (candles, i, side) => (ichimokuExit(linesOf(candles), i, side) ? [{ part: 'CLOUD', all: true }] : []),
  };
}

export const ICHIMOKU_CLOUD = ichimokuCloud();
