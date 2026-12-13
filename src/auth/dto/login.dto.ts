import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  /** Email or mobile number. */
  @IsOptional()
  @IsString()
  @MaxLength(254)
  identifier?: string;

  /** Older apps send the email here; also accepts a mobile number. */
  @IsOptional()
  @IsString()
  @MaxLength(254)
  email?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(72)
  password!: string;
}
