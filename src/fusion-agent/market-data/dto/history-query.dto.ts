import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class HistoryQueryDto {
  @IsString() symbol: string;
  @IsIn(['1m', '5m', '15m', '30m', '1h', '4h', '1d']) timeframe: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5000) limit = 500;
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
}
