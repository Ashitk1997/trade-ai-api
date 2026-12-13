import {
  CANDLESTICK_STRATEGY_CATALOG,
  candlestickStrategyMeta,
} from '../candlestick-strategies/candlestick-strategy.catalog';
import {
  CandlestickStrategyConfig,
  CandlestickStrategyId,
} from '../candlestick-strategies/candlestick-strategy.types';
import { IndiaCandlestickConfigRecord } from './schemas/india-candlestick-config.schema';
import { instrumentDisplayName } from './upstox/upstox-interval.util';

export const INDIA_CANDLESTICK_CATALOG = CANDLESTICK_STRATEGY_CATALOG;

export function defaultIndiaCandlestickConfig(strategyId: CandlestickStrategyId) {
  return {
    strategyId,
    enabled: false,
    instrumentKey: 'NSE_INDEX|Nifty 50',
    symbol: 'NIFTY',
    timeframe: '15M' as const,
    entryMode: 'BREAKOUT' as const,
    tickSizeOverride: undefined as number | undefined,
    swingLeftBars: 2,
    swingRightBars: 2,
    minimumRiskReward: 0.5,
    telegramChatId: undefined as string | undefined,
    notificationsEnabled: true,
    notifyPatternDetected: true,
    notifyConfirmed: true,
    notifyEntry: true,
    notifyTpSl: true,
    optionsItmAlerts: true as boolean,
    optionStrikeStep: undefined as number | undefined,
  };
}

export function indiaRowToEngineConfig(row: IndiaCandlestickConfigRecord): CandlestickStrategyConfig {
  return {
    strategyId: row.strategyId,
    enabled: row.enabled,
    symbol: row.symbol?.trim() || instrumentDisplayName(row.instrumentKey),
    timeframe: row.timeframe,
    entryMode: row.entryMode,
    pipSizeOverride: row.tickSizeOverride,
    swingLeftBars: row.swingLeftBars,
    swingRightBars: row.swingRightBars,
    minimumRiskReward: row.minimumRiskReward,
    telegramChatId: row.telegramChatId,
    notificationsEnabled: row.notificationsEnabled,
    notifyPatternDetected: row.notifyPatternDetected,
    notifyConfirmed: row.notifyConfirmed,
    notifyEntry: row.notifyEntry,
    notifyTpSl: row.notifyTpSl,
    optionalBos: false,
    optionalFvg: false,
    optionalVolume: false,
    optionalEma: false,
    optionalAtrSlBuffer: false,
    mt5AutoTradeEnabled: false,
    mt5Volume: 0.01,
  };
}

export { candlestickStrategyMeta };