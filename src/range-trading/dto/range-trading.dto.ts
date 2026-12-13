import { IsBoolean, IsIn, IsMongoId, IsNumber, IsObject, IsOptional, IsString, Max, Min } from 'class-validator';

export class UpsertRangeStrategyConfigDto {
  @IsOptional()
  @IsString()
  symbol?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  timeframe?: number;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(['PAPER', 'LIVE', 'BOTH'])
  tradingMode?: 'PAPER' | 'LIVE' | 'BOTH';

  @IsOptional()
  @IsObject()
  params?: Record<string, number>;
}

export class RangeBacktestDto {
  @IsMongoId()
  accountId!: string;

  @IsOptional()
  @IsString()
  symbol?: string;

  @IsOptional()
  @IsNumber()
  @Min(100)
  @Max(20_000)
  maxBars?: number;

  @IsOptional()
  @IsObject()
  params?: Record<string, number>;

  @IsOptional()
  @IsNumber()
  spreadPoints?: number;

  @IsOptional()
  @IsNumber()
  commissionPointsPerTrade?: number;
}
