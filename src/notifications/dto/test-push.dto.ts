import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import type { NotificationKind } from '../notification.types';
import type { PushSoundProfile } from '../notification-sounds';

export class TestPushDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  body?: string;

  @IsOptional()
  @IsIn(['error', 'warn', 'info', 'success'])
  kind?: NotificationKind;

  /** Override FCM sound profile (default / error / warn / success / trade). */
  @IsOptional()
  @IsIn(['default', 'error', 'warn', 'success', 'trade'])
  soundProfile?: PushSoundProfile;
}