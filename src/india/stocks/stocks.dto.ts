import { IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { STOCK_TIMEFRAMES } from './stock-rules';

export class SaveStockAlertDto {
  @IsIn([...STOCK_TIMEFRAMES]) timeframe!: number;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() withSell?: boolean;
  @IsOptional() @IsBoolean() starredOnly?: boolean;
  @IsOptional() @IsString() @MaxLength(80)
  @Matches(/^$|^-?\d{1,20}$|^@[A-Za-z0-9_]{4,64}$/, { message: 'Enter a Telegram chat ID (a number such as -1001234567890) or an @channel name.' })
  telegramChatId?: string;
}

export class StarStockDto {
  @IsString() @MaxLength(30) symbol!: string;
  @IsBoolean() starred!: boolean;
}
