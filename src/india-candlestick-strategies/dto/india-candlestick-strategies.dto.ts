import { IsBoolean, IsEnum, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';
import {
  CANDLESTICK_STRATEGY_IDS,
  CANDLESTICK_TIMEFRAMES,
  CandlestickStrategyId,
} from '../../candlestick-strategies/candlestick-strategy.types';

export class UpsertIndiaCandlestickConfigDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  instrumentKey?: string;

  @IsOptional()
  @IsString()
  symbol?: string;

  @IsOptional()
  @IsEnum(CANDLESTICK_TIMEFRAMES)
  timeframe?: (typeof CANDLESTICK_TIMEFRAMES)[number];

  @IsOptional()
  @IsEnum(['BREAKOUT', 'RETEST'])
  entryMode?: 'BREAKOUT' | 'RETEST';

  @IsOptional()
  @IsNumber()
  tickSizeOverride?: number;

  @IsOptional()
  @IsNumber()
  swingLeftBars?: number;

  @IsOptional()
  @IsNumber()
  swingRightBars?: number;

  @IsOptional()
  @IsNumber()
  minimumRiskReward?: number;

  @IsOptional()
  @IsString()
  telegramChatId?: string;

  @IsOptional()
  @IsBoolean()
  notificationsEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyPatternDetected?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyConfirmed?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyEntry?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyTpSl?: boolean;

  @IsOptional()
  @IsBoolean()
  optionsItmAlerts?: boolean;

  @IsOptional()
  @IsNumber()
  optionStrikeStep?: number;
}

export class UpstoxConnectDto {
  @IsString()
  accessToken!: string;
}

export class IndiaCandlestickBacktestDto {
  @IsOptional()
  @IsString()
  instrumentKey?: string;

  @IsOptional()
  @IsString()
  symbol?: string;

  @IsOptional()
  @IsEnum(CANDLESTICK_TIMEFRAMES)
  timeframe?: (typeof CANDLESTICK_TIMEFRAMES)[number];

  @IsOptional()
  @IsString()
  fromDate?: string;

  @IsOptional()
  @IsString()
  toDate?: string;

  @IsOptional()
  @IsNumber()
  @Min(500)
  @Max(20_000)
  maxBars?: number;

  @IsOptional()
  @IsNumber()
  spread?: number;
}

export function assertIndiaCandlestickStrategyId(id: string): CandlestickStrategyId {
  if (!(CANDLESTICK_STRATEGY_IDS as readonly string[]).includes(id)) {
    throw new Error(`Invalid strategy id: ${id}`);
  }
  return id as CandlestickStrategyId;
}