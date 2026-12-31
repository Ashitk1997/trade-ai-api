import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class FusionMt5AccountDto {
  @IsString() accountId!: string;
  @IsNumber() @Min(0.01) @Max(100) volume!: number;
  @IsOptional() @IsObject() profitProtect?: Record<string, unknown>;
}

export class UpdateFusionAlertSettingsDto {
  @IsOptional() @IsArray() @IsString({ each: true }) defaultAlertTimeframes?: string[];
  @IsOptional() @IsObject() perSymbol?: Record<string, string[]>;
  @IsOptional() @IsBoolean() telegramEnabled?: boolean;
  @IsOptional() @IsString() telegramChatId?: string;
  @IsOptional() @IsString() newsTelegramChatId?: string;
  @IsOptional() @IsBoolean() pushEnabled?: boolean;
  @IsOptional() @IsBoolean() newsAlertsEnabled?: boolean;
  @IsOptional() @IsBoolean() calendarAlertsEnabled?: boolean;
  @IsOptional() @IsBoolean() intelCautionTelegramEnabled?: boolean;
  @IsOptional() @IsNumber() @Min(2) @Max(60) intelCautionTelegramIntervalMin?: number;
  @IsOptional() @IsNumber() @Min(5) @Max(120) intelCautionTelegramCooldownMin?: number;
  @IsOptional() @IsNumber() weightTechnical?: number;
  @IsOptional() @IsNumber() weightNews?: number;
  @IsOptional() @IsNumber() weightSocial?: number;
  @IsOptional() @IsBoolean() learnedStrategyAlertsEnabled?: boolean;
  @IsOptional() @IsNumber() @Min(1) learnedStrategyMinOccurrence?: number;
  /** SL trail: at TP1 the SL moves to the entry. */
  @IsOptional() @IsBoolean() slTrail?: boolean;
  @IsOptional() @IsBoolean() mt5AutoTradeEnabled?: boolean;
  /** A trade for every alert, also while an earlier one of the same side runs. */
  @IsOptional() @IsBoolean() mt5AutoTradeEveryAlert?: boolean;
  @IsOptional() @IsNumber() @Min(0) @Max(50) mt5AutoTradeEntryTolerancePoints?: number;
  @IsOptional() @IsBoolean() mt5AutoTradeOmitTakeProfit?: boolean;
  @IsOptional() @IsNumber() @Min(0) @Max(100_000) mt5AutoTradeDailyMinProfitUsd?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(500) mt5AutoTradeDailyMinProfitApproachUsd?: number;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => FusionMt5AccountDto)
  mt5AutoTradeAccounts?: FusionMt5AccountDto[];
}