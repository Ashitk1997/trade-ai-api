import { PriceBar } from '../strategies/strategy.types';

export const CANDLESTICK_STRATEGY_IDS = [
  'BULLISH_ENGULFING',
  'MORNING_STAR',
  'HAMMER',
  'BEARISH_ENGULFING',
  'EVENING_STAR',
  'SHOOTING_STAR',
] as const;

export type CandlestickStrategyId = (typeof CANDLESTICK_STRATEGY_IDS)[number];

export const CANDLESTICK_TIMEFRAMES = ['1M', '5M', '15M', '30M', '1H', '4H', '1D'] as const;
export type CandlestickTimeframe = (typeof CANDLESTICK_TIMEFRAMES)[number];

export const CANDLESTICK_SIGNAL_STATUSES = [
  'PATTERN_DETECTED',
  'WAITING_FOR_CONFIRMATION',
  'CONFIRMED',
  'WAITING_FOR_ENTRY',
  'ENTRY_TRIGGERED',
  'TP_HIT',
  'SL_HIT',
  'INVALIDATED',
  'CANCELLED',
  'EXPIRED',
] as const;

export type CandlestickSignalStatus = (typeof CANDLESTICK_SIGNAL_STATUSES)[number];

export type CandlestickEntryType = 'BREAKOUT' | 'RETEST';

export type SelectedTpType = 'RR_1_2' | 'PREVIOUS_SWING_HIGH' | 'PREVIOUS_SWING_LOW' | 'NONE';

export type CandlestickSignalType = 'BUY' | 'SELL';

export interface CandlestickStrategyMeta {
  id: CandlestickStrategyId;
  name: string;
  direction: CandlestickSignalType;
  groupKey: string;
}

export interface CandlestickStrategyConfig {
  strategyId: CandlestickStrategyId;
  enabled: boolean;
  symbol: string;
  timeframe: CandlestickTimeframe;
  broker?: string;
  entryMode: CandlestickEntryType;
  /** Override pip size when broker spec unavailable */
  pipSizeOverride?: number;
  swingLeftBars: number;
  swingRightBars: number;
  minimumRiskReward: number;
  telegramChatId?: string;
  notificationsEnabled: boolean;
  notifyPatternDetected: boolean;
  notifyConfirmed: boolean;
  notifyEntry: boolean;
  notifyTpSl: boolean;
  optionalBos: boolean;
  optionalFvg: boolean;
  optionalVolume: boolean;
  optionalEma: boolean;
  optionalAtrSlBuffer: boolean;
  atrSlMultiplier?: number;
  accountId?: string;
  mt5AutoTradeEnabled: boolean;
  mt5Volume: number;
}

export interface PatternDetectionContext {
  symbol: string;
  timeframe: CandlestickTimeframe;
  bars: PriceBar[];
  /** Index of the last fully closed candle */
  closedIndex: number;
  pipSize: number;
  config: CandlestickStrategyConfig;
}

export interface DetectedPattern {
  strategyId: CandlestickStrategyId;
  signalType: CandlestickSignalType;
  patternBarIndices: number[];
  patternHigh: number;
  patternLow: number;
  entryTriggerPrice: number;
  patternDetectedAt: number;
  needsNextCandleConfirmation: boolean;
  metadata?: Record<string, unknown>;
}

export interface SignalLevelPlan {
  entryPrice: number;
  patternHigh: number;
  patternLow: number;
  stopLoss: number;
  slBufferPips: number;
  pipSize: number;
  riskDistance: number;
  rrTarget: number;
  swingTarget: number | null;
  finalTakeProfit: number | null;
  selectedTpType: SelectedTpType;
  actualRiskReward: number | null;
}

export interface CandlestickSignalPayload extends SignalLevelPlan {
  strategyId: CandlestickStrategyId;
  strategyName: string;
  symbol: string;
  timeframe: CandlestickTimeframe;
  signalType: CandlestickSignalType;
  patternDetected: boolean;
  confirmationStatus: 'PENDING' | 'CONFIRMED';
  entryType: CandlestickEntryType;
  status: CandlestickSignalStatus;
  signalTime: number;
  candleCloseTime: number;
  signalId: string;
  patternBarIndices: number[];
}

export function isCandlestickStrategyId(value: string): value is CandlestickStrategyId {
  return (CANDLESTICK_STRATEGY_IDS as readonly string[]).includes(value);
}

export function timeframeToMinutes(tf: CandlestickTimeframe): number {
  switch (tf) {
    case '1M': return 1;
    case '5M': return 5;
    case '15M': return 15;
    case '30M': return 30;
    case '1H': return 60;
    case '4H': return 240;
    case '1D': return 1440;
    default: return 15;
  }
}

export function minutesToTimeframe(minutes: number): CandlestickTimeframe {
  const map: Record<number, CandlestickTimeframe> = {
    1: '1M',
    5: '5M',
    15: '15M',
    30: '30M',
    60: '1H',
    240: '4H',
    1440: '1D',
  };
  return map[minutes] ?? '15M';
}