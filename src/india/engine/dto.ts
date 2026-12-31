import { IsBoolean, IsIn, ValidateIf, IsInt, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { UNDERLYINGS } from '../broker/broker.types';
import { tradingStrategies } from '../strategy/strategy.registry';
import { TIMEFRAMES } from '../strategy/strategy.types';
import { TARGET_CHOICES } from '../strategy/target';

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

/** Settings of a configurable strategy (Ichimoku Cloud, FVG + IFVG). Checked in settingsProblem. */
export class StrategyOptionsDto {
  /** Sent by older apps; the strategy no longer has these two rules, so they are not saved. */
  @IsOptional() @IsBoolean() rangeFilter?: boolean;
  @IsOptional() @IsBoolean() strictLagging?: boolean;
  @IsOptional() @IsIn(['BUY', 'SELL', 'BOTH']) tradeSide?: 'BUY' | 'SELL' | 'BOTH';
  /** Widest SL in percent of the index; 0 = no limit. */
  @IsOptional() @IsNumber() @Min(0) @Max(5) maxStopPercent?: number;
  /** Trades entered in one day; 0 = no limit. */
  @IsOptional() @IsInt() @Min(0) @Max(50) maxTradesPerDay?: number;
  /** FVG + IFVG: the entries it takes. */
  @IsOptional() @IsBoolean() enablePullback?: boolean;
  @IsOptional() @IsBoolean() enableBreakaway?: boolean;
  @IsOptional() @IsBoolean() enableIfvg?: boolean;
  /** Any strategy without `fixedTarget`: the target in R; 0 = the strategy's own. */
  @IsOptional() @IsIn([...TARGET_CHOICES], { message: 'Choose a target from 1:1 to 1:5, or the strategy default.' }) targetR?: number;
  /** SL in index points from the entry; 0 = the strategy's own. */
  @IsOptional() @IsNumber() @Min(0) @Max(5000) stopPoints?: number;
  /** Any strategy: at TP1 half of the lots is sold and the SL moves to the entry. */
  @IsOptional() @IsBoolean() slTrail?: boolean;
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
  /** Trailing stop, as in CreateDeploymentDto. A `trailDistanceR` of null turns it off; left out, it stays as it is. */
  @ValidateIf((dto: UpdateDeploymentDto) => typeof dto.trailDistanceR === 'number')
  @IsNumber({}, { message: 'Enter when the trailing stop starts, in R.' }) @Min(0) @Max(20) trailStartR?: number;
  @ValidateIf((dto: UpdateDeploymentDto) => dto.trailDistanceR !== null && (dto.trailDistanceR !== undefined || dto.trailStartR !== undefined || dto.trailRemoveTarget !== undefined))
  @IsNumber({}, { message: 'Enter how far the trailing stop stays behind, in R.' }) @Min(0.1) @Max(20) trailDistanceR?: number | null;
  @IsOptional() @IsBoolean() trailRemoveTarget?: boolean;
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

/** One real order far below the market, cancelled again, to check the broker connection. */
export class TestOrderDto {
  @IsIn([...UNDERLYINGS]) underlying!: string;
  @IsIn(['CE', 'PE']) optionType!: 'CE' | 'PE';
  @IsBoolean() confirm!: boolean;
}

/** Live trading limits. */
export class LiveLimitsDto {
  @IsOptional() @IsInt() @Min(1) @Max(50) maxLots?: number;
  /** Rupees of loss in one day (booked and open) after which live trading stops until tomorrow. */
  @IsOptional() @IsInt() @Min(500) @Max(1_000_000) maxDailyLoss?: number;
}
