import { IsArray, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { STOCK_FILTERS, STOCK_LISTS, YEAR_SORTS, type StockFilter, type YearSort } from './stock-export';
import { PAGE_TIMEFRAMES, STOCK_TIMEFRAMES } from './stock-rules';

export class SaveStockAlertDto {
  @IsIn([...STOCK_TIMEFRAMES]) timeframe!: number;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() withSell?: boolean;
  @IsOptional() @IsBoolean() starredOnly?: boolean;
  @IsOptional() @IsString() @MaxLength(80)
  @Matches(/^$|^-?\d{1,20}$|^@[A-Za-z0-9_]{4,64}$/, { message: 'Enter a Telegram chat ID (a number such as -1001234567890) or an @channel name.' })
  telegramChatId?: string;
}

/** The page's list as a file, with the filters picked there. */
export class ExportStocksDto {
  @IsIn(PAGE_TIMEFRAMES.map(String)) timeframe!: string;
  @IsIn(['pdf', 'csv']) format!: 'pdf' | 'csv';
  @IsIn([...STOCK_LISTS]) list!: (typeof STOCK_LISTS)[number];
  @IsOptional() @IsIn([...STOCK_FILTERS]) filter?: StockFilter;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsString() @MaxLength(100) industry?: string;
  /** Only on the page of the years. */
  @IsOptional() @IsIn([...YEAR_SORTS]) sort?: YearSort;
}

export class StarStockDto {
  @IsString() @MaxLength(30) symbol!: string;
  @IsBoolean() starred!: boolean;
}
