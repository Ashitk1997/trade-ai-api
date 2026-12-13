import { IsInt, IsNumber, IsOptional, Max, Min } from 'class-validator';

export class ClosePositionDto {
  @IsInt()
  @Min(1)
  ticket!: number;

  /** 0 = close full position (MetaRPC default). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  volume?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(500)
  slippage?: number;
}