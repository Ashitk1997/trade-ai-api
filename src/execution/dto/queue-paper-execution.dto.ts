import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class QueuePaperExecutionDto {
  @IsString()
  @MinLength(8)
  @MaxLength(80)
  @Matches(/^[A-Za-z0-9_-]+$/)
  executionId!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(80)
  @Matches(/^[A-Za-z0-9_-]+$/)
  signalId!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(32)
  symbol!: string;

  @IsIn(['BUY', 'SELL'])
  direction!: 'BUY' | 'SELL';

  @IsOptional()
  @IsNumber()
  @Min(0)
  entryPrice?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  stopLoss?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  takeProfit?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200_000)
  timeframe?: number;
}
