import { IsEnum } from 'class-validator';
import type { UserRole } from '../../users/user-role';

export class AdminSetRoleDto {
  @IsEnum(['user', 'admin', 'super_admin'])
  role!: UserRole;
}