import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';

export class OwnerStrategiesDto {
  /** Keys that are off for customers; all others are on. */
  @IsArray() @ArrayMaxSize(300) @IsString({ each: true }) @MaxLength(80, { each: true })
  disabled!: string[];
}

export class StrategyOverrideDto {
  @IsString() @MaxLength(80)
  key!: string;

  @IsBoolean()
  enabled!: boolean;
}

export class CustomerAccessDto {
  @IsOptional() @IsBoolean()
  telegramSettings?: boolean;

  /** Only the strategies that differ from the list for everybody. */
  @IsOptional() @IsArray() @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => StrategyOverrideDto)
  overrides?: StrategyOverrideDto[];
}
