import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ReentrySlRowDto } from '../../auto-trade/dto/reentry-sl-row.dto';
import { LossGuardDto } from '../../auto-trade/dto/loss-guard.dto';

export class TelegramConnectPhoneDto {
  @IsString()
  @MinLength(8)
  phoneNumber!: string;
}

export class TelegramVerifyCodeDto {
  @IsString()
  @MinLength(4)
  code!: string;
}

export class TelegramVerifyPasswordDto {
  @IsString()
  @MinLength(1)
  password!: string;
}

export class TelegramGroupRowDto {
  @IsString()
  @MinLength(1)
  chatId!: string;

  @IsString()
  @MinLength(1)
  title!: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class TelegramUpsertGroupsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TelegramGroupRowDto)
  groups!: TelegramGroupRowDto[];
}

export class TelegramSetGroupEnabledDto {
  @IsBoolean()
  enabled!: boolean;
}

export class TelegramNotifyLiveDto {
  @IsBoolean()
  enabled!: boolean;
}

export class TelegramMessageForwardDto {
  @IsBoolean()
  enabled!: boolean;

  @ValidateIf((o: TelegramMessageForwardDto) => o.enabled === true)
  @IsString()
  @MinLength(1)
  destinationChatId?: string;

  @IsOptional()
  @IsString()
  destinationTitle?: string;
}

export class TelegramAccountProfitProtectDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => LossGuardDto)
  lossGuard?: LossGuardDto;

  @IsOptional()
  @IsNumber()
  @Min(50)
  @Max(99)
  bookPct?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(99)
  bookRetracePct?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  bookVolumePct?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(99)
  fullCloseRetracePct?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(5000)
  minPeakPoints?: number;

  @IsOptional()
  @IsIn(['POINTS', 'RISK_PCT'])
  minPeakMode?: 'POINTS' | 'RISK_PCT';

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(99)
  minRiskPct?: number;

  @IsOptional()
  @IsBoolean()
  reEntryEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  reEntryUseLastBookVolume?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(500)
  reEntrySlPoints?: number;

  /** Re-entry SL per symbol. Not sent = keep the stored list; [] = clear it. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => ReentrySlRowDto)
  reEntrySlBySymbol?: ReentrySlRowDto[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(50)
  maxCycles?: number;

  @IsOptional()
  @IsBoolean()
  untilTpOnly?: boolean;

  @IsOptional()
  @IsBoolean()
  oppositeFilter?: boolean;

  @IsOptional()
  @IsBoolean()
  targetLadderEnabled?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  targetLadderTp1Pct?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(100)
  targetLadderTp2Pct?: number;
}

export class TelegramAccountSmartOrderDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(100)
  volume?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.00001)
  stopLossPoints?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.00001)
  takeProfitPoints?: number;
}

export class TelegramAutoTradeAccountVolumeDto {
  @IsMongoId()
  accountId!: string;

  @IsNumber()
  @Min(0.01)
  @Max(100)
  volume!: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => TelegramAccountProfitProtectDto)
  profitProtect?: TelegramAccountProfitProtectDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => TelegramAccountSmartOrderDto)
  smartOrder?: TelegramAccountSmartOrderDto;
}

export class TelegramSmartOrderDto {
  @IsMongoId()
  accountId!: string;

  @IsNumber()
  @Min(0.01)
  @Max(100)
  volume!: number;

  @IsNumber()
  @Min(0.00001)
  stopLossPoints!: number;

  @IsNumber()
  @Min(0.00001)
  takeProfitPoints!: number;
}

export class TelegramSmartOrderSettingsDto {
  @IsBoolean()
  enabled!: boolean;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => TelegramSmartOrderDto)
  orders!: TelegramSmartOrderDto[];
}

export class TelegramAutoTradeDto {
  @IsBoolean()
  enabled!: boolean;

  @IsOptional()
  @IsBoolean()
  smartOrderEnabled?: boolean;

  @IsOptional()
  @IsMongoId()
  accountId?: string;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(100)
  volume?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TelegramAutoTradeAccountVolumeDto)
  accountVolumes?: TelegramAutoTradeAccountVolumeDto[];

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(500)
  entryTolerancePoints?: number;

  @IsOptional()
  @IsBoolean()
  trailSlEnabled?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(5000)
  trailStartPoints?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(5000)
  trailSlUpsidePoints?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(5000)
  trailSlDownsidePoints?: number;

  @IsOptional()
  @IsBoolean()
  omitTakeProfit?: boolean;

}

export class TelegramTrailSlToggleDto {
  @IsBoolean()
  enabled!: boolean;
}

export class TelegramHistoryImportDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

const TELEGRAM_EXPORT_RANGES = ['today', 'last_week', 'last_3_months', 'custom'] as const;
export type TelegramExportRangeDto = (typeof TELEGRAM_EXPORT_RANGES)[number];

export class TelegramSignalsExportDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @IsString({ each: true })
  chatIds!: string[];

  @IsIn(TELEGRAM_EXPORT_RANGES)
  range!: TelegramExportRangeDto;

  /** IST calendar start (inclusive) — required when range is custom. */
  @ValidateIf((body: TelegramSignalsExportDto) => body.range === 'custom')
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  fromDate?: string;

  /** IST calendar end (inclusive) — required when range is custom. */
  @ValidateIf((body: TelegramSignalsExportDto) => body.range === 'custom')
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  toDate?: string;
}