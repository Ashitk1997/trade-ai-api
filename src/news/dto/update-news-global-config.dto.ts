import {
  IsArray,
  IsBoolean,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';

export class UpdateNewsGlobalConfigDto {
  @IsOptional()
  @IsObject()
  impactWeights?: Record<string, number>;

  @IsOptional()
  @IsObject()
  strengthThresholds?: { lowMax: number; mediumMax: number; highMax: number };

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(30)
  syncLookbackDays?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(60)
  syncLookaheadDays?: number;

  @IsOptional()
  @IsNumber()
  @Min(5)
  @Max(120)
  alertApproachMinutes?: number;

  @IsOptional()
  @IsNumber()
  @Min(5)
  @Max(120)
  alertReleaseLookbackMinutes?: number;

  @IsOptional()
  @IsNumber()
  @Min(15_000)
  @Max(600_000)
  alertSchedulerMs?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(60)
  marketConfirmMinMinutes?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.05)
  @Max(10)
  defaultMaxSpreadPrice?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(10)
  defaultMaxVolatilityRangeRatio?: number;

  @IsOptional()
  @IsObject()
  defaultRiskWindows?: Record<string, { beforeMinutes: number; afterMinutes: number; enabled: boolean }>;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  filterCountries?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  filterCurrencies?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  syncImportanceLevels?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  eventWatchPatterns?: string[];

  @IsOptional()
  @IsString()
  fomcRssUrl?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(120)
  fomcRssCacheMinutes?: number;

  @IsOptional()
  @IsBoolean()
  blockLowImpactInDefaultWindow?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(7)
  @Max(365)
  backtestDefaultDays?: number;

  @IsOptional()
  @IsNumber()
  @Min(6)
  @Max(168)
  fomcEventWindowHours?: number;
}