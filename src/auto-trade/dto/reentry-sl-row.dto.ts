import { IsNumber, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { REENTRY_SL_LIMITS } from '../reentry-sl-by-symbol.util';

/** Re-entry SL (points) for one symbol. */
export class ReentrySlRowDto {
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  symbol!: string;

  @IsNumber()
  @Min(REENTRY_SL_LIMITS.minPoints)
  @Max(REENTRY_SL_LIMITS.maxPoints)
  points!: number;
}
