import { ArrayMaxSize, IsArray, IsMongoId, IsOptional } from 'class-validator';

export class CancelPendingBulkDto {
  /** Omit = every connected MT5 account with pending orders. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsMongoId({ each: true })
  accountIds?: string[];
}