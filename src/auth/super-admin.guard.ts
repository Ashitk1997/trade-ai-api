import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from './auth.guard';
import { isSuperAdmin } from '../users/user-role';

@Injectable()
export class SuperAdminGuard extends AuthGuard {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const allowed = await super.canActivate(context);
    if (!allowed) return false;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!isSuperAdmin(request.user.role)) {
      throw new ForbiddenException('Super admin access is required.');
    }
    return true;
  }
}