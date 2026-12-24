import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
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
}
