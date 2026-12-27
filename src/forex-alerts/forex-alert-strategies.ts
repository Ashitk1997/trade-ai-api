import { candlestickStrategyMeta } from '../candlestick-strategies/candlestick-strategy.catalog';
import { isCandlestickStrategyId } from '../candlestick-strategies/candlestick-strategy.types';
import { defaultAutoTradeTimeframe, mergedStrategyCatalog } from '../strategies/strategy-catalog';
import { MT5_TF_SECONDS } from '../strategies/mt5-timeframes';
import { StrategyId } from '../strategies/strategy.types';

/** Symbols a user can pick. Gold engines only make sense on gold. */
export const FOREX_SYMBOLS = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'BTCUSD'] as const;
export const CANDLESTICK_TIMEFRAMES_MIN = [1, 5, 15, 30, 60, 240, 1440] as const;

/** Short names in the messages: "#GS XAUUSD BUY 2650.50". */
const CODES: Record<string, string> = {
  GOLD_SCALP: 'GS', GOLD_SCALP_H1: 'GSH1', GOLD_SCALP_M5: 'GSM5', GOLD_SCALP_2H4: 'GS2H4', GOLD_SCALP_SWEEP: 'GSS',
  EMA_CROSS: 'EMA', EMA_200_CROSS: 'EMA200', SMC_GOLD_CHALLENGE: 'SMCC', RANGE_TRADING: 'RT', BREAKOUT_RETEST_FIB: 'BRF',
  MTF_TREND_FOLLOWING: 'MTF', SMART_SR_BREAKOUT: 'SSR', XAUUSD_MRPC_SCALP: 'MRPC', XAUUSD_MRPC_SWING: 'MRPCS',
  XAUUSD_MRPC_SWING_H4: 'MRPCH4', XAUUSD_SESSION_BREAKOUT: 'XSB', PDH_PDL_FVG_FIB: 'PDS', PDH_PDL_BREAKOUT_FVG: 'PDB', PDH_PDL_MID_SWEEP: 'PDM', FVG_IFVG: 'FVG',
  BULLISH_ENGULFING: 'BUE', BEARISH_ENGULFING: 'BE', MORNING_STAR: 'MS', EVENING_STAR: 'ES', HAMMER: 'HM', SHOOTING_STAR: 'SS',
};

export type ForexAlertStrategy = {
  id: string;
  name: string;
  code: string;
  kind: 'engine' | 'candlestick';
  /** BUY, SELL, or BOTH for engines. */
  side: 'BUY' | 'SELL' | 'BOTH';
  summary: string;
  /** Minutes. Engines run on their own timeframe; candlestick patterns on any. */
  timeframes: number[];
  symbols: string[];
};

/** MT5 hour codes (16385 = H1…) as minutes. */
export function minutesOf(timeframe: number): number {
  const seconds = MT5_TF_SECONDS[timeframe];
  return seconds ? seconds / 60 : timeframe;
}

/** Minutes as MetaRPC wants them: up to M30 as is, hours as 0x4000 + hours (H1 = 16385, D1 = 16408). */
export function toMt5Timeframe(minutes: number): number {
  if (minutes >= 0x4000) return minutes;
  return minutes >= 60 && minutes % 60 === 0 ? 0x4000 + minutes / 60 : minutes;
}

export function strategyCodeOf(id: string): string {
  return CODES[id] ?? id.split('_').map((word) => word[0]).join('').slice(0, 5);
}

const goldOnly = (id: string) => /^(GOLD_|XAUUSD_|SMC_GOLD|RANGE_TRADING|SMART_SR|PDH_PDL_MID_SWEEP|FVG_IFVG)/.test(id);

/** Strategies whose rules move the stop to the entry once TP1 is hit (half is closed there). */
const BREAKEVEN_AFTER_TP1: ReadonlySet<string> = new Set(['PDH_PDL_MID_SWEEP']);

export function breakevenAfterTarget1(strategyId: string): boolean {
  return BREAKEVEN_AFTER_TP1.has(strategyId);
}

/** Every strategy of the Forex Strategies page (the backtest's list without those that send no alerts), with what the alerts need. */
export function forexAlertStrategies(): ForexAlertStrategy[] {
  return mergedStrategyCatalog().filter((row) => !row.noAlerts).map((row) => {
    const candle = isCandlestickStrategyId(row.id);
    return {
      id: row.id,
      name: row.name,
      code: strategyCodeOf(row.id),
      kind: candle ? 'candlestick' : 'engine',
      side: candle ? candlestickStrategyMeta(row.id as never).direction : 'BOTH',
      summary: row.description ?? '',
      timeframes: candle ? [...CANDLESTICK_TIMEFRAMES_MIN] : [minutesOf(defaultAutoTradeTimeframe(row.id as StrategyId))],
      symbols: !candle && goldOnly(row.id) ? ['XAUUSD'] : [...FOREX_SYMBOLS],
    };
  });
}

export function findForexAlertStrategy(id: string): ForexAlertStrategy | undefined {
  return forexAlertStrategies().find((row) => row.id === id);
}
