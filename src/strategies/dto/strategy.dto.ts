import {
  IsBoolean,
  IsIn,
  IsInt,
  IsMongoId,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { STRATEGY_IDS } from '../strategy.types';

export class BacktestProfitProtectionDto {
  @IsIn(['AUTO', 'TELEGRAM'])
  mode!: 'AUTO' | 'TELEGRAM';

  @IsInt() @Min(1) @Max(99)
  minRiskPct = 50;

  @IsNumber() @Min(0) @Max(5000)
  minPeakPoints = 0;

  @IsInt() @Min(1) @Max(99)
  retracePct = 50;

  @IsInt() @Min(1) @Max(100)
  bookPct = 50;

  @IsInt() @Min(0) @Max(99)
  fullCloseRetracePct = 0;

  @IsBoolean()
  reEntryEnabled = false;

  @IsNumber() @Min(0.01) @Max(5000)
  reEntrySlPoints = 5;

  @IsBoolean()
  reEntryUseLastBookVolume = true;

  @IsInt() @Min(0) @Max(100)
  maxCycles = 0;
}

export class SaveStrategyProfileDto {
  @IsOptional()
  @IsMongoId()
  id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @IsIn(STRATEGY_IDS)
  strategyId!: (typeof STRATEGY_IDS)[number];

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  symbol!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  volume!: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  /** M1–M30 minutes, or MT5 enums (e.g. H1=16385, D1=16408). */
  @Max(200_000)
  timeframe?: number;

  @IsOptional()
  @IsMongoId()
  accountId?: string;

  @IsOptional()
  @IsObject()
  params?: Record<string, number>;
}

export class StrategyLabDto {
  @IsMongoId()
  accountId!: string;

  @IsIn(STRATEGY_IDS)
  strategyId!: (typeof STRATEGY_IDS)[number];

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  symbol!: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(200_000)
  timeframe?: number;

  @IsOptional()
  @IsNumber()
  @Min(20)
  @Max(2000)
  maxBars?: number;

  @IsOptional()
  @IsObject()
  params?: Record<string, number>;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => BacktestProfitProtectionDto)
  profitProtection?: BacktestProfitProtectionDto;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  lots?: number;

  /** IST calendar dates — load the same candle window as backtest (EMA 200 chart ↔ report). */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  historyFromDate?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  historyToDate?: string;
}

/** Chart data works without a connected MT5 account (falls back to public candles). */
export class ChartDataDto {
  @IsOptional()
  @IsMongoId()
  accountId?: string;

  @IsIn(STRATEGY_IDS)
  strategyId!: (typeof STRATEGY_IDS)[number];

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  symbol!: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(200_000)
  timeframe?: number;

  @IsOptional()
  @IsNumber()
  @Min(20)
  @Max(2000)
  maxBars?: number;

  @IsOptional()
  @IsObject()
  params?: Record<string, number>;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  historyFromDate?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  historyToDate?: string;
}

export class BacktestReportDto {
  @IsOptional()
  @IsMongoId()
  accountId?: string;

  @ValidateIf((input: BacktestReportDto) => !input.strategyId)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  presetId?: string;

  @ValidateIf((input: BacktestReportDto) => !input.presetId)
  @IsIn(STRATEGY_IDS)
  strategyId?: (typeof STRATEGY_IDS)[number];

  @IsString()
  @MinLength(1)
  @MaxLength(32)
  symbol!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  fromDate!: string;

  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  toDate!: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  lots?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  spread?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  slippage?: number;

  /** TP4 exists only for the PDH/PDL sweep strategy (other strategies treat it as TP3). */
  @IsIn(['TP1', 'TP2', 'TP3', 'TP4', 'ALL'])
  exitMode!: 'TP1' | 'TP2' | 'TP3' | 'TP4' | 'ALL';

  /** Largest SL distance in a backtest (price points). A narrower strategy SL is kept. */
  @IsOptional()
  @IsNumber()
  @Min(0.1)
  @Max(5000)
  maxStopLossPoints?: number;

  /** ALL keeps every weekday. MON_WED keeps only Monday, Tuesday, and Wednesday in IST. */
  @IsOptional()
  @IsIn(['ALL', 'MON_WED'])
  tradingDays?: 'ALL' | 'MON_WED';

  /** Overrides merged on top of strategy catalog defaults (same as chart / Strategy Lab). */
  @IsOptional()
  @IsObject()
  params?: Record<string, number>;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => BacktestProfitProtectionDto)
  profitProtection?: BacktestProfitProtectionDto;

  /** Candle timeframe (minutes or MT5 enum). Omit when using bothTimeframes on EMA 20/50 → 200. */
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(200_000)
  timeframe?: number;

  /** Run EMA 20/50 → 200 on M5 and M15 together. */
  @IsOptional()
  @IsBoolean()
  bothTimeframes?: boolean;

  @IsOptional()
  @IsIn(['100_1000', '500_5000', '1000_10000'])
  challengeTier?: '100_1000' | '500_5000' | '1000_10000';
}
