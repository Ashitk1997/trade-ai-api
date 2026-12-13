import { ArrayMaxSize, IsArray, IsInt, IsMongoId, IsNumber, IsOptional, Min } from 'class-validator';

export class ModifyPositionsBulkDto {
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
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0)
  stopLoss?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0)
  takeProfit?: number;
}