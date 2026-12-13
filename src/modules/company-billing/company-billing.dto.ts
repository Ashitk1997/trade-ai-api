import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../platform/pagination.dto';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export class UpdateCompanyWalletDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{3}$/)
  currency?: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0)
  ratePerTerminalHour?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  lowBalanceThreshold?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1)
  reconciliationTolerance?: number;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  autoRechargeAuthorized?: boolean;
}

export class RecordProviderBalanceDto {
  @ApiProperty({ type: Number })
  @IsNumber({ maxDecimalPlaces: 2 })
  balance!: number;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  asOf?: Date;
}

export class RecordRechargeDto {
  @ApiProperty({ type: Number })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{3}$/)
  currency?: string;

  @ApiProperty({ type: String, format: 'date-time' })
  @Type(() => Date)
  @IsDate()
  paidAt!: Date;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  method?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RecordAdjustmentDto {
  /** Signed amount: + credit, − debit. */
  @ApiProperty({ type: Number, description: 'Signed amount: + credit, - debit' })
  @IsNumber({ maxDecimalPlaces: 2 })
  amount!: number;

  @ApiProperty({ type: String })
  @IsString()
  @MaxLength(500)
  note!: string;
}

export class UsageQueryDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @Matches(MONTH, { message: 'month must be YYYY-MM' })
  month?: string;

  @ApiPropertyOptional({ enum: ['terminal', 'customer'] })
  @IsOptional()
  @IsIn(['terminal', 'customer'])
  groupBy?: 'terminal' | 'customer';
}

export class CreateReconciliationDto {
  @ApiProperty({ type: String })
  @Matches(MONTH, { message: 'month must be YYYY-MM' })
  month!: string;

  @ApiProperty({ type: Number })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  providerReportedCost!: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  providerReportedHours?: number;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class LedgerQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['recharge', 'provider_charge', 'adjustment'] })
  @IsOptional()
  @IsIn(['recharge', 'provider_charge', 'adjustment'])
  type?: 'recharge' | 'provider_charge' | 'adjustment';
}
