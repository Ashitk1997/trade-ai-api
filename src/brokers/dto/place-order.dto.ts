import {
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { MT5_EXECUTION_TYPES, Mt5ExecutionType } from '../mt5-order-types';

export class PlaceOrderDto {
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  symbol!: string;

  /** Preferred. Legacy clients may send `side` for market orders only. */
  @ValidateIf((o: PlaceOrderDto) => !o.side)
  @IsIn(MT5_EXECUTION_TYPES)
  orderType?: Mt5ExecutionType;

  @ValidateIf((o: PlaceOrderDto) => !o.orderType)
  @IsIn(['BUY', 'SELL'])
  side?: 'BUY' | 'SELL';

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100)
  volume!: number;

  /** Pending / stop trigger price — required for non-market types. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(0)
  price?: number;

  /** Stop-limit entry price (MetaRPC stopLimitPrice). */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(0)
  stopLimitPrice?: number;

  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(0.00001)
  stopLoss!: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 5 })
  @Min(0)
  takeProfit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  comment?: string;

  /** Skip news risk window when allowed by user settings (logged). */
  @IsOptional()
  @IsBoolean()
  newsRiskOverride?: boolean;
}