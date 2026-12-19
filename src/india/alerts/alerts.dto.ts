import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { UNDERLYINGS } from '../broker/broker.types';
import { STRATEGIES } from '../strategy/strategy.registry';
import { TIMEFRAMES } from '../strategy/strategy.types';

/** A Telegram chat ID (-100…, a number) or a public @channel name. Empty clears it. */
const CHAT_ID = /^$|^-?\d{1,20}$|^@[A-Za-z0-9_]{4,64}$/;
const CHAT_MESSAGE = 'Enter a Telegram chat ID (a number such as -1001234567890) or an @channel name.';

export class UpdateAlertChannelDto {
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) telegramChatId?: string;
  /** Free group: entries only, without SL or targets. Empty switches it off. */
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) freeChatId?: string;
  /** Join link of the premium group, shown in the free group. Empty: no link. */
  @IsOptional() @IsString() @MaxLength(200)
  @Matches(/^$|^https:\/\/[^\s"<>]+$/, { message: 'Enter a link that starts with https://, such as https://t.me/+abc.' })
  premiumLink?: string;
}

export class CreateAlertSettingDto {
  @IsIn(STRATEGIES.map((strategy) => strategy.id)) strategyId!: string;
  @IsIn([...UNDERLYINGS]) underlying!: string;
  @IsIn([...TIMEFRAMES]) timeframe!: number;
  @IsNumber() @Min(0) @Max(1000) slBufferPoints!: number;
  @IsOptional() @IsInt() @Min(1) @Max(1000) lots?: number;
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) telegramChatId?: string;
  /** Also send its entries to the free group. Default true. */
  @IsOptional() @IsBoolean() sendFree?: boolean;
}

export class UpdateAlertSettingDto {
  @IsOptional() @IsBoolean() sendFree?: boolean;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsNumber() @Min(0) @Max(1000) slBufferPoints?: number;
  @IsOptional() @IsInt() @Min(1) @Max(1000) lots?: number;
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) telegramChatId?: string;
}

export class TestAlertDto {
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) telegramChatId?: string;
  /** With a strategy: every message it can send, with made-up levels, instead of the one-line check. */
  @IsOptional() @IsIn(STRATEGIES.map((strategy) => strategy.id)) strategyId?: string;
  @IsOptional() @IsIn([...UNDERLYINGS]) underlying?: string;
  @IsOptional() @IsIn([...TIMEFRAMES]) timeframe?: number;
}
