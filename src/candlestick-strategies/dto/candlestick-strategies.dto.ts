import { IsBoolean, IsEnum, IsNumber, IsObject, IsOptional, IsString, Max, Min } from 'class-validator';
import { CANDLESTICK_STRATEGY_IDS, CANDLESTICK_TIMEFRAMES, CandlestickStrategyId } from '../candlestick-strategy.types';

export class UpsertCandlestickConfigDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  symbol?: string;

  @IsOptional()
  @IsEnum(CANDLESTICK_TIMEFRAMES)
  timeframe?: (typeof CANDLESTICK_TIMEFRAMES)[number];

  @IsOptional()
  @IsString()
  broker?: string;

  @IsOptional()
  @IsEnum(['BREAKOUT', 'RETEST'])
  entryMode?: 'BREAKOUT' | 'RETEST';

  @IsOptional()
  @IsNumber()
  pipSizeOverride?: number;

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
  @IsString()
  accountId?: string;

  @IsOptional()
  @IsBoolean()
  mt5AutoTradeEnabled?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(100)
  mt5Volume?: number;
}

export class CandlestickBacktestDto {
  /** Without a connected MT5 account the backtest uses free data. */
  @IsOptional()
  @IsString()
  accountId?: string;

  @IsOptional()
  @IsString()
  symbol?: string;

  @IsOptional()
  @IsEnum(CANDLESTICK_TIMEFRAMES)
  timeframe?: (typeof CANDLESTICK_TIMEFRAMES)[number];

  @IsOptional()
  @IsNumber()
  maxBars?: number;

  @IsOptional()
  @IsNumber()
  spread?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  lots?: number;

  /** Every trade uses exactly this SL distance (price points). Omit for the pattern SL. */
  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(5000)
  maxStopLossPoints?: number;

  @IsOptional()
  @IsObject()
  profitProtection?: Record<string, unknown>;

  /** SL trail: half closed halfway to the target, the SL of the rest at the entry. */
  @IsOptional()
  @IsBoolean()
  slTrail?: boolean;
}

export function assertCandlestickStrategyId(id: string): CandlestickStrategyId {
  if (!(CANDLESTICK_STRATEGY_IDS as readonly string[]).includes(id)) {
    throw new Error(`Invalid strategy id: ${id}`);
  }
  return id as CandlestickStrategyId;
}