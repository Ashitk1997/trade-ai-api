import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { PaginationQueryDto } from '../../modules/platform/pagination.dto';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class OwnerInvoicesQueryDto extends PaginationQueryDto {
  /** IST date, YYYY-MM-DD (inclusive). */
  @IsOptional()
  @Matches(DATE, { message: 'from must be YYYY-MM-DD.' })
  from?: string;

  @IsOptional()
  @Matches(DATE, { message: 'to must be YYYY-MM-DD.' })
  to?: string;

  @IsOptional()
  @IsIn(['payment', 'owner_grant'])
  source?: 'payment' | 'owner_grant';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class InvoiceSettingsDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MaxLength(400) address?: string;
  @IsOptional() @IsString() @MaxLength(120) email?: string;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @MaxLength(20) pan?: string;
  @IsOptional() @IsString() @MaxLength(400) footer?: string;

  @IsOptional() @IsBoolean() gstEnabled?: boolean;
  @IsOptional() @IsString() @MaxLength(15) gstin?: string;
  @IsOptional() @IsString() @MaxLength(2) gstStateCode?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(40) gstRatePercent?: number;
  @IsOptional() @IsString() @MaxLength(8) sacCode?: string;
}
