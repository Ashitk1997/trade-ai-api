import { isGoldSymbol } from '../news/news-order.util';
import {
  GOLD_EMA_ID, GOLD_EMA_LIVE_BARS, goldEmaEntry, goldEmaExit, goldEmaLines, goldEmaNote, goldEmaStopPoints,
} from '../strategies/gold-ema.strategy';
import type { CrossEngine } from './ichimoku-auto-trade';

/** Gold 40/75 EMA on the same order code as Ichimoku Cloud: entry and exit at the cross, emergency SL at the broker. */
export const GOLD_EMA_ENGINE: CrossEngine = {
  strategyId: GOLD_EMA_ID,
  name: 'Gold 40/75 EMA',
  commentTag: 'GEM',
  liveBars: GOLD_EMA_LIVE_BARS,
  exitText: 'EMA 40 and EMA 75 crossed back',
  openText: (stopLoss) => `emergency SL ${stopLoss}. Exit when EMA 40 and EMA 75 cross back.`,
  blocked: (_account, symbol) => (isGoldSymbol(symbol) ? undefined : `Gold 40/75 EMA trades gold only, not ${symbol}.`),
  read: (bars, params) => {
    const lines = goldEmaLines(bars);
    return {
      entry: (i) => goldEmaEntry(bars, lines, i, goldEmaStopPoints(params)),
      exit: (i, side) => goldEmaExit(lines, i, side),
      note: () => goldEmaNote(lines, bars.length - 1),
      maxTradesPerDay: 0,
    };
  },
};
