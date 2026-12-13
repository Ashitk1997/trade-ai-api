import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

const LINE_ROLES = ['entry', 'sl', 'tp', 'symbol', 'side', 'ignore'] as const;

class ParserTemplateFieldsDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsIn([...LINE_ROLES, null, ''], { each: true })
  roles?: Array<(typeof LINE_ROLES)[number] | null | ''>;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  defaultSymbol?: string;
}

export class ParserTemplatePreviewDto extends ParserTemplateFieldsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(6000)
  sampleMessage!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(3000)
  selectedText!: string;

  /** Optional other message to read with the learned rules. */
  @IsOptional()
  @IsString()
  @MaxLength(6000)
  testMessage?: string;
}

export class CreateParserTemplateDto extends ParserTemplateFieldsDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(6000)
  sampleMessage!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(3000)
  selectedText!: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  groupIds?: string[];
}

export class UpdateParserTemplateDto extends ParserTemplateFieldsDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(6000)
  sampleMessage?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(3000)
  selectedText?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  groupIds?: string[];
}
