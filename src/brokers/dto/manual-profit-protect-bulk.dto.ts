import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { ReentrySlRowDto } from '../../auto-trade/dto/reentry-sl-row.dto';
import { LossGuardDto } from '../../auto-trade/dto/loss-guard.dto';

export class ManualProfitProtectSettingsDto {
  @IsBoolean()
  enabled!: boolean;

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
  @IsInt()
  @Min(1)
  @Max(99)
  bookRetracePct?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  bookVolumePct?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(99)
  fullCloseRetracePct?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  minPeakPoints?: number;

  @IsOptional()
  @IsIn(['POINTS', 'RISK_PCT'])
  minPeakMode?: 'POINTS' | 'RISK_PCT';

  @IsOptional()
  @IsInt()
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
  reEntrySlPoints?: number;

  /** Re-entry SL per symbol. Not sent = keep the stored list; [] = clear it. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => ReentrySlRowDto)
  reEntrySlBySymbol?: ReentrySlRowDto[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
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
  @IsInt()
  @Min(1)
  @Max(99)
  targetLadderTp1Pct?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99)
  targetLadderTp2Pct?: number;
}

export class ManualProfitProtectBulkDto {
  @IsArray()
  @ArrayMaxSize(8)
  @IsMongoId({ each: true })
  accountIds!: string[];

  @ValidateNested()
  @Type(() => ManualProfitProtectSettingsDto)
  profitProtect!: ManualProfitProtectSettingsDto;
}