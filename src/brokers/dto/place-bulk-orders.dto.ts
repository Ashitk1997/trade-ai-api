import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsMongoId, IsNumber, IsOptional, Max, Min, ValidateNested } from 'class-validator';
import { PlaceOrderDto } from './place-order.dto';

export class BulkAccountVolumeDto {
  @IsMongoId()
  accountId!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  volume!: number;
}

export class PlaceBulkOrdersDto extends PlaceOrderDto {
  /** Omit or leave empty to use every connected MT5 account. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsMongoId({ each: true })
  accountIds?: string[];

  /** Per-account lot size; overrides top-level `volume` for matching accounts. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => BulkAccountVolumeDto)
  accountVolumes?: BulkAccountVolumeDto[];
}