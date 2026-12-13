import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterPushDeviceDto {
  @IsString()
  @MinLength(20)
  @MaxLength(512)
  token!: string;

  @IsIn(['android', 'ios', 'web'])
  platform!: 'android' | 'ios' | 'web';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  deviceId?: string;
}

export class UnregisterPushDeviceDto {
  @IsString()
  @MinLength(20)
  @MaxLength(512)
  token!: string;
}