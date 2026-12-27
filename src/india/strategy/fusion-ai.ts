import { LOOKBACK_DAYS } from '../broker/broker.types';
import { groupMinutes } from '../backtest/simulate';
import { atr, combine, FusionDecision, indexLevels, technicalScore } from '../fusion/fusion-scores';
import { shouldAlert } from '../fusion/fusion-rules';
import type { AlertUntil } from '../fusion/fusion.schema';
import { istClock } from '../market/session';
import type { Bar, Setup, Strategy, StrategyContext, StrategyParams } from './strategy.types';

/**
 * India Fusion AI as an auto-trade strategy: the same rules as the Fusion AI backtest (fusion-backtest.ts), so live
 * trading matches it. Only the technical score is used (the backtest has no past option chains or news).
 * - A scan after each 5-minute candle; BUY CE / BUY PE when the score turns to it from the previous candle's decision,
 *   from 09:30 to the "entries until" time, at least 15 minutes after the last setup.
 * - Bought at once (MARKET). SL 1.5 x ATR (index limits), target 1:2 where everything is sold. 1:1 is not a partial exit.
 * - The opposite call closes the open trade (REVERSED) and buys the other side. 15:15 squares off.
 */

export const FUSION_AI_ID = 'FUSION_AI';
export const FUSION_ENTRY_UNTIL = ['13:00', '15:15'] as const;
/** The live scan runs about this long after a candle closes; the backtest uses the same. */
const SCAN_DELAY_S = 20;
const CANDLE_S = 300;

const closed = (bars: Bar[], size: number, close: number) => bars.filter((bar) => bar.time + size <= close);

/** The decision of the scan after the 5-minute candle that closes at `close`, and the 5-minute candles it used. */
export function fusionDecisionAt(bars5: Bar[], close: number, expiryDay: boolean): { bars: Bar[]; decision: FusionDecision; score: number } {
  const bars = closed(bars5, CANDLE_S, close);
  const technical = technicalScore(bars, closed(groupMinutes(bars, 15), 900, close), closed(groupMinutes(bars, 60), 3600, close));
  const combined = combine({ technical: technical.score }, expiryDay);
  return { bars, decision: combined.decision, score: combined.score };
}

export const FUSION_AI: Strategy = {
  id: FUSION_AI_ID,
  name: 'India Fusion AI',
  summary:
    'Scores trend, momentum, opening range and day levels after every 5-minute candle. Buys a call or put when the score '
    + 'turns strong, SL 1.5 x ATR, sells all at 1:2. The opposite call reverses the trade; 15:15 squares off.',
  side: 'BOTH',
  timeframes: [5],
  defaultSlBuffer: 0,
  noSlBuffer: true,
  reverses: true,
  fixedTarget: true,
  entryUntil: FUSION_ENTRY_UNTIL,
  feature: 'india_fusion',
  evaluate(closedBars: Bar[], params: StrategyParams, _freeFrom?: number, context?: StrategyContext): Setup | null {
    const last = closedBars[closedBars.length - 1];
    if (!context || !last) return null;
    const close = last.time + CANDLE_S;
    const since = istClock(last.time).midnight - LOOKBACK_DAYS * 86_400;
    const bars5 = closedBars.filter((bar) => bar.time >= since);
    const now = fusionDecisionAt(bars5, close, context.expiryDay);
    const previous = fusionDecisionAt(bars5, close - CANDLE_S, context.expiryDay).decision;
    const lastAlertAt = context.lastSetupAt === undefined ? undefined : context.lastSetupAt + CANDLE_S + SCAN_DELAY_S;
    const until = params.entryUntil ?? FUSION_ENTRY_UNTIL[0];
    if (!shouldAlert({ decision: now.decision, expiryDay: context.expiryDay }, previous, lastAlertAt, close + SCAN_DELAY_S, until as AlertUntil)) {
      return null;
    }
    const side = now.decision === 'BUY_CE' ? 'BUY' : 'SELL';
    if (context.openSide === side) return null;
    const levels = indexLevels(context.underlying, now.decision, last.close, atr(now.bars.slice(-40)))!;
    return { side, entryType: 'MARKET', entry: levels.entry, stopLoss: levels.stop, target: levels.target2, barTime: last.time };
  },
};
