import { IsMongoId, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class ZoneBasketScanDto {
  @IsMongoId()
  accountId!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  symbol?: string;
}