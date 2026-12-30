import { ArrayMaxSize, ArrayNotEmpty, ArrayUnique, IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { FILE_FORMATS, type FileFormat } from '../backtest/backtest-file';
import { UNDERLYINGS } from '../broker/broker.types';
import { ALERT_UNTIL_OPTIONS, type AlertUntil } from './fusion.schema';

export class UpdateFusionSettingDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(3) @IsIn([...UNDERLYINGS], { each: true }) underlyings?: string[];
  /** Empty: the India alerts chat. */
  @IsOptional() @IsString() @MaxLength(80)
  @Matches(/^$|^-?\d{1,20}$|^@[A-Za-z0-9_]{4,64}$/, { message: 'Enter a Telegram chat ID (a number such as -1001234567890) or an @channel name.' })
  telegramChatId?: string;
  @IsOptional() @IsBoolean() aiExplain?: boolean;
  /** No new alert from this IST time. */
  @IsOptional() @IsIn([...ALERT_UNTIL_OPTIONS]) alertUntil?: AlertUntil;
  /** SL trail: at TP1 the stop loss moves to the entry. */
  @IsOptional() @IsBoolean() slTrail?: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A backtest of the agent on past candles: dates (both included), indices and the alert end. */
export class CreateFusionBacktestDto {
  @Matches(DAY, { message: 'Enter the start date as YYYY-MM-DD.' }) from!: string;
  @Matches(DAY, { message: 'Enter the end date as YYYY-MM-DD.' }) to!: string;
  @IsArray() @ArrayNotEmpty({ message: 'Choose at least one index.' }) @ArrayUnique({ message: 'Choose each index once.' })
  @IsIn([...UNDERLYINGS], { each: true })
  underlyings!: string[];
  @IsOptional() @IsIn([...ALERT_UNTIL_OPTIONS]) alertUntil?: AlertUntil;
  /** SL trail: the stop loss moves to the entry at TP1. */
  @IsOptional() @IsBoolean() slTrail?: boolean;
}

export class FusionExportDto {
  @IsIn(FILE_FORMATS) format!: FileFormat;
}
