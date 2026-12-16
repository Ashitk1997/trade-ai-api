import { ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthenticatedRequest, AuthGuard } from '../../auth/auth.guard';
import { isPlatformStaff } from '../../users/user-role';

/** Normal login. Until INDIA_ACCESS=all only admins may use India auto trade. */
@Injectable()
export class IndiaGuard extends AuthGuard {
  constructor(jwt: JwtService, private readonly config: ConfigService) {
    super(jwt);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!(await super.canActivate(context))) return false;
    const { user } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const open = this.config.get<string>('INDIA_ACCESS')?.trim().toLowerCase() === 'all';
    if (!open && !isPlatformStaff(user.role)) {
      throw new ForbiddenException('India auto trade is not open to customers yet.');
    }
    return true;
  }
}
