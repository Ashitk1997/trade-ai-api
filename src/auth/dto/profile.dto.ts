import { IsISO8601, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';

/** An empty string clears the field. */
const filled = (_: unknown, value: unknown) => value !== '' && value !== null && value !== undefined;

export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  fullName?: string;

  @IsOptional()
  @ValidateIf(filled)
  @IsString()
  @Matches(/^\+?[0-9][0-9 ()-]{5,22}$/, { message: 'phone: digits, spaces, "-", "(", ")" and an optional leading +.' })
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  city?: string;

  @IsOptional()
  @ValidateIf(filled)
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @IsOptional()
  @ValidateIf(filled)
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'dateOfBirth must be YYYY-MM-DD.' })
  dateOfBirth?: string;

  @IsOptional()
  @ValidateIf(filled)
  @IsString()
  @Matches(/^@?[A-Za-z0-9_]{5,32}$/, { message: 'telegramUsername: 5–32 letters, digits or "_".' })
  telegramUsername?: string;
}

export class UpdateAvatarDto {
  /** data:image/jpeg|png|webp;base64,… — the app resizes the photo to 256×256 first. */
  @IsString()
  @MaxLength(400_000, { message: 'Photo is too large. Use a smaller image.' })
  @Matches(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/, { message: 'Photo must be a JPG, PNG or WEBP image.' })
  dataUrl!: string;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(1)
  @MaxLength(72)
  currentPassword!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(72)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z\d]).+$/, {
    message: 'Password must include upper, lower, numeric, and special characters.',
  })
  newPassword!: string;
}
