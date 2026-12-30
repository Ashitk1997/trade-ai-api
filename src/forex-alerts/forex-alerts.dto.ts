import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { CANDLESTICK_TIMEFRAMES_MIN, FOREX_SYMBOLS, forexAlertStrategies } from './forex-alert-strategies';

/** A Telegram chat ID (-100…, a number) or a public @channel name. Empty clears it. */
const CHAT_ID = /^$|^-?\d{1,20}$|^@[A-Za-z0-9_]{4,64}$/;
const CHAT_MESSAGE = 'Enter a Telegram chat ID (a number such as -1001234567890) or an @channel name.';
const STRATEGY_IDS = () => forexAlertStrategies().map((row) => row.id);
/** Every timeframe a strategy can run on (engines have their own, see forex-alert-strategies.ts). */
const TIMEFRAMES = () => [...new Set([...CANDLESTICK_TIMEFRAMES_MIN, ...forexAlertStrategies().flatMap((row) => row.timeframes)])];

export class UpdateForexChannelDto {
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) telegramChatId?: string;
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) freeChatId?: string;
  @IsOptional() @IsString() @MaxLength(200)
  @Matches(/^$|^https:\/\/[^\s"<>]+$/, { message: 'Enter a link that starts with https://, such as https://t.me/+abc.' })
  premiumLink?: string;
}

export class CreateForexAlertDto {
  @IsIn(STRATEGY_IDS()) strategyId!: string;
  @IsIn([...FOREX_SYMBOLS]) symbol!: string;
  @IsIn(TIMEFRAMES()) timeframe!: number;
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) telegramChatId?: string;
  @IsOptional() @IsBoolean() sendFree?: boolean;
  @IsOptional() @IsBoolean() mt5AutoTrade?: boolean;
  @IsOptional() @IsString() @MaxLength(40) accountId?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(100) lots?: number;
  /** SL trail of the MT5 order. */
  @IsOptional() @IsBoolean() slTrail?: boolean;
}

export class UpdateForexAlertDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() sendFree?: boolean;
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) telegramChatId?: string;
  @IsOptional() @IsBoolean() mt5AutoTrade?: boolean;
  @IsOptional() @IsString() @MaxLength(40) accountId?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(100) lots?: number;
  /** SL trail of the MT5 order. */
  @IsOptional() @IsBoolean() slTrail?: boolean;
}

export class TestForexAlertDto {
  @IsOptional() @IsString() @MaxLength(80) @Matches(CHAT_ID, { message: CHAT_MESSAGE }) telegramChatId?: string;
  /** With a strategy: every message it can send, with made-up levels, instead of the one-line check. */
  @IsOptional() @IsIn(STRATEGY_IDS()) strategyId?: string;
  @IsOptional() @IsIn([...FOREX_SYMBOLS]) symbol?: string;
  @IsOptional() @IsInt() timeframe?: number;
}
