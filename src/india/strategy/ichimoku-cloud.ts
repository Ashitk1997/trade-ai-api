import { ichimokuEntry, ichimokuExits, ichimokuLines, IchimokuLines, resolveIchimokuSettings } from '../../strategies/ichimoku-cloud.strategy';
import type { StrategyParams as IchimokuParams } from '../../strategies/strategy.types';
import { Bar, Strategy } from './strategy.types';

/** Candles read for a new setup: the cloud needs 77, the rest settles the ATR. */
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
    summary: 'Enters when a candle closes beyond the cloud with all lines aligned and the Chikou line free of candles and cloud; no trade in consolidation. SL beyond the cloud. Exits go by lots: 1 lot leaves at the conversion line, 2 lots one by one, 3 or more in thirds, each part when a candle closes beyond the next line (conversion or base; a line can sell again after the price came back over it). A close back in the cloud or 3:15 sells everything left.',
    side: 'BOTH',
    configurable: true,
    oneAtATime: true,
    defaultSlBuffer: 0,
    // 60-minute candles: seven a day.
    lookbackDays: 45,
    evaluate(closedBars, { slBufferPoints, rangeFilter, strictLagging, tradeSide }) {
      const bars = closedBars.slice(-HISTORY);
      const last = bars.length - 1;
      const chosen = {
        ...settings,
        rangeFilter: rangeFilter ?? settings.rangeFilter,
        strictLagging: strictLagging ?? settings.strictLagging,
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
    partExits: (candles, i, side) => ichimokuExits(candles, linesOf(candles), i, side)
      .map((part) => ({ part, ...(part === 'CLOUD' ? { all: true } : {}) })),
  };
}

export const ICHIMOKU_CLOUD = ichimokuCloud();
