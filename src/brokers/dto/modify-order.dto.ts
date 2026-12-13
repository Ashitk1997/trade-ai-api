import { IsInt, IsNumber, IsOptional, Min } from 'class-validator';

export class ModifyOrderDto {
  @IsInt()
  @Min(1)
  ticket!: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0)
  price?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0)
  stopLoss?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 8 })
  @Min(0)
  takeProfit?: number;
}