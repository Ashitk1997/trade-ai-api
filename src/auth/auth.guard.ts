import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { accountBlock, blockedError } from './account-block';

export interface AuthenticatedRequest extends Request {
  user: { id: string; email: string; role: 'user' | 'admin' | 'super_admin' };
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length)
      : undefined;

    if (!token) {
      throw new UnauthorizedException('Authentication is required.');
    }

    let payload: { sub: string; email: string; role: 'user' | 'admin' | 'super_admin' };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired access token.');
    }
    // A banned user is signed out of every app, not only refused at the next login.
    const block = await accountBlock(payload.sub);
    if (block) throw blockedError(block);
    request.user = { id: payload.sub, email: payload.email, role: payload.role };
    return true;
  }
}