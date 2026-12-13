import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  Matches,
  IsObject,
} from 'class-validator';

export class UpdateBrokerAccountDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  displayName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(180)
  serverName?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{1,20}$/)
  accountLogin?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  password?: string;

  @IsOptional()
  @IsIn(['CLUSTER', 'HOST'])
  connectionMode?: 'CLUSTER' | 'HOST';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(['PAPER_TRADING', 'LIVE'])
  tradingMode?: 'PAPER_TRADING' | 'LIVE';

  @IsOptional()
  @IsBoolean()
  liveTradingEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  tradingAllowed?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000)
  dailyMinProfitUsd?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(500)
  dailyMinProfitApproachUsd?: number;

  /** Profit lock: % of the day's peak profit that may be given back (5–90). */
  @IsOptional()
  @IsNumber()
  @Min(5)
  @Max(90)
  dailyProfitLockGivebackPct?: number;

  /** Profit lock, opt-in: keep trading after the lock closes everything (re-arms from the booked profit). */
  @IsOptional()
  @IsBoolean()
  dailyProfitLockKeepTrading?: boolean;

  /** Canonical → broker symbol, e.g. { "XAUUSD": "GOLD" }. Send {} to clear. Validated in the service. */
  @IsOptional()
  @IsObject()
  symbolMap?: Record<string, string>;

  /** Appended to unmapped canonical symbols, e.g. "m" or ".r". Send "" to clear. */
  @IsOptional()
  @IsString()
  @MaxLength(8)
  symbolSuffix?: string;
}
