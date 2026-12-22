import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

/** Ban (suspended) or unban a user. */
export class AdminSetSuspendedDto {
  @IsBoolean()
  suspended!: boolean;

  /** Owner's note; never shown to the user. */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;

  /** Tell the user the account is blocked (default). False: the app acts as on an ended session. */
  @IsOptional()
  @IsBoolean()
  showMessage?: boolean;
}