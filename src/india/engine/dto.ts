import { IsBoolean, IsIn, ValidateIf, IsInt, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { UNDERLYINGS } from '../broker/broker.types';
import { tradingStrategies } from '../strategy/strategy.registry';
import { TIMEFRAMES } from '../strategy/strategy.types';

export class ConnectAccountDto {
  @IsString() @IsNotEmpty() brokerId!: string;
  @IsString() @IsNotEmpty() @MaxLength(40) clientId!: string;
  @IsString() @IsNotEmpty() @MaxLength(4000) accessToken!: string;
}

export class StartLoginDto {
  @IsString() @IsNotEmpty() brokerId!: string;
  @IsOptional() @IsString() @MaxLength(40) clientId?: string;
}

/** What the broker's login page sent back (Dhan: tokenId, Zerodha: request_token, Angel One: auth_token...). */
export class FinishLoginDto {
  @IsOptional() @IsString() @MaxLength(500) tokenId?: string;
  @IsOptional() @IsString() @MaxLength(500) request_token?: string;
  @IsOptional() @IsString() @MaxLength(4000) auth_token?: string;
  @IsOptional() @IsString() @MaxLength(4000) refresh_token?: string;
  @IsOptional() @IsString() @MaxLength(4000) feed_token?: string;
}

/** Owner console: a broker turned on or off, and its keys. A key left out keeps its value; '' removes it. */
export class BrokerSettingsDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsObject() keys?: Record<string, string>;
}

/** Settings of a configurable strategy (Ichimoku Cloud). Checked in settingsProblem. */
export class StrategyOptionsDto {
  /** Skip consolidation. */
  @IsOptional() @IsBoolean() rangeFilter?: boolean;
  /** The lagging line (Chikou) must be free of the candles around it and of the cloud. */
  @IsOptional() @IsBoolean() strictLagging?: boolean;
  @IsOptional() @IsIn(['BUY', 'SELL', 'BOTH']) tradeSide?: 'BUY' | 'SELL' | 'BOTH';
  /** Trades entered in one day; 0 = no limit. */
  @IsOptional() @IsInt() @Min(0) @Max(50) maxTradesPerDay?: number;
}

export class CreateDeploymentDto extends StrategyOptionsDto {
  @IsIn(tradingStrategies().map((strategy) => strategy.id)) strategyId!: string;
  @IsIn([...UNDERLYINGS]) underlying!: string;
  @IsIn([...TIMEFRAMES]) timeframe!: number;
  @IsInt() @Min(1) @Max(1000) lots!: number;
  /** Index points beyond the pattern high/low. */
  @IsNumber() @Min(0) @Max(1000) slBufferPoints!: number;
  /** Trailing stop in R (entry to stop): starts at this profit and stays this far behind. Both or neither. */
  @ValidateIf((dto: CreateDeploymentDto) => dto.trailDistanceR !== undefined || dto.trailStartR !== undefined)
  @IsNumber({}, { message: 'Enter when the trailing stop starts, in R.' }) @Min(0) @Max(20) trailStartR?: number;
  @ValidateIf((dto: CreateDeploymentDto) => dto.trailDistanceR !== undefined || dto.trailStartR !== undefined)
  @IsNumber({}, { message: 'Enter how far the trailing stop stays behind, in R.' }) @Min(0.1) @Max(20) trailDistanceR?: number;
  /** Only with a trailing stop. */
  @IsOptional() @IsBoolean() trailRemoveTarget?: boolean;
  /** Strategies with entry end times (India Fusion AI): "13:00" or "15:15". Checked in settingsProblem. */
  @IsOptional() @Matches(/^\d{2}:\d{2}$/) entryUntil?: string;
}

export class UpdateDeploymentDto extends StrategyOptionsDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  /** LIVE places real orders. Switching to it needs `confirmLive: true`. */
  @IsOptional() @IsIn(['PAPER', 'LIVE']) mode?: 'PAPER' | 'LIVE';
  @IsOptional() @IsBoolean() confirmLive?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(1000) lots?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1000) slBufferPoints?: number;
  @IsOptional() @Matches(/^\d{2}:\d{2}$/) entryUntil?: string;
}

/** Positions page: close every open trade now in profit, or in loss; PAPER or LIVE only, else both. */
export class ClosePositionsDto {
  @IsIn(['PROFIT', 'LOSS']) which!: 'PROFIT' | 'LOSS';
  @IsOptional() @IsIn(['ALL', 'PAPER', 'LIVE']) mode?: 'ALL' | 'PAPER' | 'LIVE';
}

export class CancelWaitingDto {
  @IsOptional() @IsIn(['ALL', 'PAPER', 'LIVE']) mode?: 'ALL' | 'PAPER' | 'LIVE';
}

/** Positions page history: trades closed between two IST days (at most a year back), with filters. Query strings. */
export class PositionHistoryDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) from!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) to!: string;
  @IsOptional() @IsIn(['ALL', 'PAPER', 'LIVE']) mode?: 'ALL' | 'PAPER' | 'LIVE';
  @IsOptional() @IsIn([...UNDERLYINGS]) underlying?: string;
  @IsOptional() @IsString() @MaxLength(60) strategyId?: string;
  @IsOptional() @IsIn(['ALL', 'PROFIT', 'LOSS']) result?: 'ALL' | 'PROFIT' | 'LOSS';
  @IsOptional() @Matches(/^[1-9]\d{0,4}$/) page?: string;
}

export class PositionExportDto extends PositionHistoryDto {
  @IsIn(['pdf', 'csv']) format!: 'pdf' | 'csv';
}

/** Sends the history report (summary picture and PDF) to one of the user's own Telegram chats. */
export class PositionTelegramDto extends PositionHistoryDto {
  @IsString() @MaxLength(64) chatId!: string;
}

/** Live trading limits. */
export class LiveLimitsDto {
  @IsOptional() @IsInt() @Min(1) @Max(50) maxLots?: number;
  /** Rupees of loss in one day (booked and open) after which live trading stops until tomorrow. */
  @IsOptional() @IsInt() @Min(500) @Max(1_000_000) maxDailyLoss?: number;
}
