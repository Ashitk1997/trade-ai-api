import { IsBoolean, IsIn, ValidateIf, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { UNDERLYINGS } from '../broker/broker.types';
import { STRATEGIES } from '../strategy/strategy.registry';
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

export class FinishLoginDto {
  @IsString() @IsNotEmpty() @MaxLength(500) tokenId!: string;
}

export class CreateDeploymentDto {
  @IsIn(STRATEGIES.map((strategy) => strategy.id)) strategyId!: string;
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
}

export class UpdateDeploymentDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(1000) lots?: number;
  @IsOptional() @IsNumber() @Min(0) @Max(1000) slBufferPoints?: number;
}
