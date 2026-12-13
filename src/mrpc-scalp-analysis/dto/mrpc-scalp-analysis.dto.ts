import { IsMongoId, IsNumber, IsObject, IsOptional, IsString, Max, Min } from 'class-validator';

export class MrpcScalpAnalyzeDto {
  @IsMongoId()
  accountId!: string;

  @IsOptional()
  @IsString()
  symbol?: string;

  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;
}

export class MrpcScalpBacktestDto {
  @IsMongoId()
  accountId!: string;

  @IsOptional()
  @IsString()
  symbol?: string;

  @IsOptional()
  @IsNumber()
  @Min(1000)
  @Max(50_000)
  maxBars?: number;

  @IsOptional()
  @IsNumber()
  spreadPoints?: number;

  @IsOptional()
  @IsNumber()
  commissionPointsPerTrade?: number;

  @IsOptional()
  @IsObject()
  params?: Record<string, unknown>;
}