import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsString, Matches, ValidateNested } from 'class-validator';
import { SYMBOL_PATTERN } from './symbol-access.util';

export class SymbolListEntryDto {
  @IsString()
  @Matches(SYMBOL_PATTERN, { message: 'symbol: 1–32 letters, digits, ".", "_", "#" or "-".' })
  symbol!: string;

  @IsBoolean()
  enabled!: boolean;
}

export class OwnerSymbolListDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => SymbolListEntryDto)
  symbols!: SymbolListEntryDto[];
}

export class UserSymbolToggleDto {
  @IsString()
  @Matches(SYMBOL_PATTERN, { message: 'symbol: 1–32 letters, digits, ".", "_", "#" or "-".' })
  symbol!: string;

  @IsBoolean()
  enabled!: boolean;
}
