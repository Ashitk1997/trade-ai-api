import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  Matches,
} from 'class-validator';

export class CreateBrokerAccountDto {
  @IsIn(['MT4', 'MT5'])
  platform!: 'MT4' | 'MT5';

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  displayName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  brokerName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(180)
  serverName!: string;

  @IsString()
  @Matches(/^\d{1,20}$/)
  accountLogin!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  password!: string;

  @IsIn(['CLUSTER', 'HOST'])
  connectionMode!: 'CLUSTER' | 'HOST';

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(65535)
  port?: number;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(['PAPER_TRADING', 'LIVE'])
  tradingMode?: 'PAPER_TRADING' | 'LIVE';

  @IsOptional()
  @IsBoolean()
  liveTradingEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  tradingAllowed?: boolean;
}