import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { LOSS_GUARD_LIMITS } from '../loss-guard.util';

/** Early exit before the SL + re-entry (see loss-guard.util.ts). Off unless `enabled` is true. */
export class LossGuardDto {
  @IsBoolean()
  enabled!: boolean;

  /** 'usd': bufferUsdPer001 dollars per 0.01 lot. 'pips': bufferPips. Missing = pips (older clients). */
  @IsOptional()
  @IsIn(['pips', 'usd'])
  bufferMode?: 'pips' | 'usd';

  /** Loss per 0.01 lot before closing, e.g. 1 → 0.01 lot = $1, 0.02 lot = $2. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(LOSS_GUARD_LIMITS.minUsd)
  @Max(LOSS_GUARD_LIMITS.maxUsd)
  bufferUsdPer001?: number;

  /** Pips past the entry before closing (XAUUSD pip = 0.1, so 3.0 price = 30 pips). */
  @IsOptional()
  @IsNumber()
  @Min(LOSS_GUARD_LIMITS.minPips)
  @Max(LOSS_GUARD_LIMITS.maxPips)
  bufferPips?: number;

  @IsOptional()
  @IsInt()
  @Min(LOSS_GUARD_LIMITS.minDelaySec)
  @Max(LOSS_GUARD_LIMITS.maxDelaySec)
  reEntryDelaySec?: number;

  /** Re-enter early between the SL and the exit level when the Fusion direction agrees. */
  @IsOptional()
  @IsBoolean()
  aiReentry?: boolean;

  /** Stop distance (price points) of an AI re-entry. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(LOSS_GUARD_LIMITS.minAiSlPoints)
  @Max(LOSS_GUARD_LIMITS.maxAiSlPoints)
  aiReentrySlPoints?: number;

  /** Fusion score (1–10) the trade's way needed for an AI re-entry. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(LOSS_GUARD_LIMITS.minAiScore)
  @Max(LOSS_GUARD_LIMITS.maxAiScore)
  aiReentryMinScore?: number;
}
