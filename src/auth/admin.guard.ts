import { ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from './auth.guard';
import { isPlatformStaff } from '../users/user-role';

@Injectable()
export class AdminGuard extends AuthGuard {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const allowed = await super.canActivate(context);
    if (!allowed) return false;
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!isPlatformStaff(request.user.role)) {
      throw new ForbiddenException('Admin access is required.');
    }
    return true;
  }
}