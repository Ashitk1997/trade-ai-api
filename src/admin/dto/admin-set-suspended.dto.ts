import { IsBoolean } from 'class-validator';

export class AdminSetSuspendedDto {
  @IsBoolean()
  suspended!: boolean;
}