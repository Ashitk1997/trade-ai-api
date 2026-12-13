import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import type { AuthenticatedRequest } from '../../auth/auth.guard';
import { auditPayload, statusOfError } from './trading-audit.util';
import { TradingAuditService } from './trading-audit.service';

/** Account named in the body (e.g. POST /auto-trade), used when the route has no :accountId. */
function bodyAccountId(body: unknown): string | undefined {
  const value = body && typeof body === 'object' ? (body as { accountId?: unknown }).accountId : undefined;
  return typeof value === 'string' ? value : undefined;
}

/**
 * Records every non-GET request on the controllers it decorates: who, what route, which account,
 * sanitised params/body, outcome and status. Read-only requests are not logged.
 */
@Injectable()
export class TradingAuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: TradingAuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<AuthenticatedRequest & {
      route?: { path?: string };
      params?: Record<string, string>;
      body?: unknown;
      ip?: string;
      headers: Record<string, string | string[] | undefined>;
      method: string;
      originalUrl?: string;
    }>();
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next.handle();
    const user = req.user;
    if (!user?.id) return next.handle();
    const started = Date.now();
    const base = {
      actorId: user.id,
      actorRole: user.role,
      action: `${req.method} ${req.route?.path ?? req.originalUrl ?? ''}`.slice(0, 200),
      accountId: req.params?.accountId ?? bodyAccountId(req.body),
      params: auditPayload(req.params),
      body: auditPayload(req.body),
      ip: req.ip,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
    };
    return next.handle().pipe(
      tap({
        next: () => undefined,
        // Status of a success is set by Nest after this point (e.g. 201), so it is not recorded.
        complete: () => this.audit.record({ ...base, outcome: 'success', durationMs: Date.now() - started }),
        error: (error: unknown) => this.audit.record({
          ...base,
          outcome: 'error',
          statusCode: statusOfError(error),
          error: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - started,
        }),
      }),
    );
  }
}
