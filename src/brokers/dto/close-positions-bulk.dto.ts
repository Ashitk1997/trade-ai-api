import { ArrayMaxSize, IsArray, IsInt, IsMongoId, IsNumber, IsOptional, Max, Min } from 'class-validator';

export class ClosePositionsBulkDto {
  /** Omit = every connected MT5 account with open positions. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsMongoId({ each: true })
  accountIds?: string[];

  /** Optional ticket allowlist, intersected with accountIds when supplied. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Min(1, { each: true })
  tickets?: number[];

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  slippage?: number;

  /**
   * Lots to close on each ticket (capped to open size). Omit or 0 = full close per position.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  volume?: number;

  /**
   * Fraction of each position to close (e.g. 0.25 = 25% of open lots per ticket).
   * Cannot be combined with volume — use one or the other.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0.01)
  @Max(1)
  volumePercent?: number;
}