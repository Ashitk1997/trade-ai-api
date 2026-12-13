import { IsArray, IsBoolean, IsEnum, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class AdminUpdateBillingPlanDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  priceMonthlyUsd?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  mt5Accounts?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  strategies?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  features?: string[];

  @IsOptional()
  @IsBoolean()
  highlighted?: boolean;

  @IsOptional()
  @IsNumber()
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsEnum(['market_days', 'calendar_month'])
  periodType?: 'market_days' | 'calendar_month';

  @IsOptional()
  @IsNumber()
  @Min(0)
  marketDaysInPeriod?: number;
}