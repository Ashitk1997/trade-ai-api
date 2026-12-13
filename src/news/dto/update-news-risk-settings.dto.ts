import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsISO8601,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

class NewsWindowDto {
  @IsInt()
  @Min(0)
  @Max(180)
  beforeMinutes!: number;

  @IsInt()
  @Min(0)
  @Max(180)
  afterMinutes!: number;

  @IsBoolean()
  enabled!: boolean;
}

export class UpdateNewsRiskSettingsDto {
  @IsOptional()
  @IsBoolean()
  filterEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  blockManualDuringNews?: boolean;

  @IsOptional()
  @IsBoolean()
  manualOverrideActive?: boolean;

  @IsOptional()
  @IsISO8601()
  manualOverrideUntil?: string;

  @IsOptional()
  @IsIn(['block', 'warn', 'allow'])
  stalePolicy?: 'block' | 'warn' | 'allow';

  @IsOptional()
  @IsBoolean()
  spreadCheckEnabled?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 })
  @Min(0.01)
  @Max(10)
  maxSpreadPrice?: number;

  @IsOptional()
  @IsBoolean()
  newsTelegramAlerts?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  telegramChatId?: string;

  @IsOptional()
  @IsBoolean()
  volatilityCheckEnabled?: boolean;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(10)
  maxVolatilityRangeRatio?: number;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => NewsWindowDto)
  windows?: Record<string, NewsWindowDto>;
}