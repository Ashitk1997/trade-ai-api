import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsMongoId,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { STRATEGY_IDS, StrategyId } from '../strategy.types';

const STRATEGY_KEYS: StrategyId[] = [...STRATEGY_IDS];

export class PublishStrategyVersionDto {
  @IsIn(STRATEGY_KEYS)
  strategyKey!: StrategyId;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(400)
  description?: string;

  @IsOptional()
  @IsObject()
  parameterDefaults?: Record<string, number>;
}

export class CreateStrategyAssignmentDto {
  @IsMongoId()
  accountId!: string;

  @IsIn(STRATEGY_KEYS)
  strategyKey!: StrategyId;

  @IsInt()
  @Min(1)
  strategyVersion!: number;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @IsString({ each: true })
  symbols!: string[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(1440, { each: true })
  timeframes!: number[];

  @IsOptional()
  @IsIn(['PAPER_TRADING', 'LIVE'])
  tradingMode?: 'PAPER_TRADING' | 'LIVE';

  @IsOptional()
  @IsBoolean()
  liveTradingEnabled?: boolean;

  @IsOptional()
  @IsObject()
  risk?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  execution?: Record<string, unknown>;
}

export class UpdateStrategyAssignmentDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  strategyVersion?: number;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @IsString({ each: true })
  symbols?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(1440, { each: true })
  timeframes?: number[];

  @IsOptional()
  @IsIn(['PAPER_TRADING', 'LIVE'])
  tradingMode?: 'PAPER_TRADING' | 'LIVE';

  @IsOptional()
  @IsBoolean()
  liveTradingEnabled?: boolean;

  @IsOptional()
  @IsObject()
  risk?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  execution?: Record<string, unknown>;
}
