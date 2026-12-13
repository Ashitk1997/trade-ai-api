import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../modules/platform/pagination.dto';
import { ALL_PLAN_FEATURES, PLAN_ID_PATTERN } from '../billing/plan-features';

export class OwnerCustomersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Part of the email' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsString()
  @Matches(PLAN_ID_PATTERN)
  planId?: string;

  @IsOptional()
  @IsIn(['trialing', 'active', 'past_due', 'canceled'])
  status?: 'trialing' | 'active' | 'past_due' | 'canceled';

  @IsOptional()
  @IsIn(['true', 'false'])
  suspended?: 'true' | 'false';
}

export class OwnerUpdateSubscriptionDto {
  @IsOptional()
  @IsString()
  @Matches(PLAN_ID_PATTERN)
  planId?: string;

  @IsOptional()
  @IsIn(['trialing', 'active', 'past_due', 'canceled'])
  status?: 'trialing' | 'active' | 'past_due' | 'canceled';

  @ApiPropertyOptional({ description: 'New end date (calendar-month plans)' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  currentPeriodEnd?: Date;

  @ApiPropertyOptional({ description: 'Add days from the current end (or from now). Starter: market-open days.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3660)
  extendDays?: number;

  @ApiPropertyOptional({ description: 'Custom MT5 account limit; 0 = plan default' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  mt5AccountLimit?: number;

  @ApiPropertyOptional({ description: 'Custom active strategy limit; 0 = plan default' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  activeStrategyLimit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class OwnerGrantAddonDto {
  @IsString()
  @Matches(PLAN_ID_PATTERN)
  planId!: string;

  @IsInt()
  @Min(1)
  @Max(3660)
  days!: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

/** Fields shared by create and update, except name (required on create, optional on update). */
class OwnerPlanCoreDto {
  @IsOptional()
  @IsNumber()
  @Min(0)
  priceMonthlyUsd?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  mt5Accounts?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  strategies?: number;

  @ApiPropertyOptional({ description: 'Pricing-card bullet points' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  features?: string[];

  @ApiPropertyOptional({ enum: ALL_PLAN_FEATURES, isArray: true })
  @IsOptional()
  @IsArray()
  @IsIn(ALL_PLAN_FEATURES, { each: true })
  featureAccess?: string[];

  @IsOptional()
  @IsBoolean()
  highlighted?: boolean;

  @IsOptional()
  @IsInt()
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsIn(['market_days', 'calendar_month'])
  periodType?: 'market_days' | 'calendar_month';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(400)
  marketDaysInPeriod?: number;

  @ApiPropertyOptional({ description: 'Give this plan to every new customer (one plan at most; not sold on Billing).' })
  @IsOptional()
  @IsBoolean()
  defaultForNewCustomers?: boolean;
}

export class OwnerPlanFieldsDto extends OwnerPlanCoreDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;
}

export class OwnerCreatePlanDto extends OwnerPlanCoreDto {
  @IsString()
  @Matches(PLAN_ID_PATTERN, { message: 'planId: 2–32 lowercase letters, digits, "-" or "_".' })
  planId!: string;

  @IsIn(['plan', 'addon'])
  kind!: 'plan' | 'addon';

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;
}

export class OwnerOrderIntentsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(['sending', 'placed', 'failed', 'unknown', 'recovered', 'not_found', 'unresolved', 'needs_check'])
  state?: string;
}
