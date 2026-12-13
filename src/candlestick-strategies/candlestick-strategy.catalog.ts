import { CandlestickStrategyConfig, CandlestickStrategyId, CandlestickStrategyMeta } from './candlestick-strategy.types';

export const CANDLESTICK_STRATEGY_CATALOG: CandlestickStrategyMeta[] = [
  { id: 'BULLISH_ENGULFING', name: 'Bullish Engulfing', direction: 'BUY', groupKey: 'GROUP_01' },
  { id: 'MORNING_STAR', name: 'Morning Star', direction: 'BUY', groupKey: 'GROUP_02' },
  { id: 'HAMMER', name: 'Hammer', direction: 'BUY', groupKey: 'GROUP_03' },
  { id: 'BEARISH_ENGULFING', name: 'Bearish Engulfing', direction: 'SELL', groupKey: 'GROUP_04' },
  { id: 'EVENING_STAR', name: 'Evening Star', direction: 'SELL', groupKey: 'GROUP_05' },
  { id: 'SHOOTING_STAR', name: 'Shooting Star', direction: 'SELL', groupKey: 'GROUP_06' },
];

export function candlestickStrategyMeta(id: CandlestickStrategyId): CandlestickStrategyMeta {
  const row = CANDLESTICK_STRATEGY_CATALOG.find((s) => s.id === id);
  if (!row) throw new Error(`Unknown candlestick strategy: ${id}`);
  return row;
}

export function defaultCandlestickStrategyConfig(strategyId: CandlestickStrategyId): CandlestickStrategyConfig {
  return {
    strategyId,
    enabled: false,
    symbol: 'XAUUSD',
    timeframe: '15M',
    entryMode: 'BREAKOUT',
    swingLeftBars: 2,
    swingRightBars: 2,
    minimumRiskReward: 0.5,
    notificationsEnabled: true,
    notifyPatternDetected: true,
    notifyConfirmed: true,
    notifyEntry: true,
    notifyTpSl: true,
    optionalBos: false,
    optionalFvg: false,
    optionalVolume: false,
    optionalEma: false,
    optionalAtrSlBuffer: false,
    mt5AutoTradeEnabled: false,
    mt5Volume: 0.01,
  };
}