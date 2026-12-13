import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { BillingService } from './billing.service';
import { PLAN_FEATURES, type PlanFeature } from './plan-features';

const FEATURE_KEY = 'plan:feature';

type FeatureRule = {
  feature: PlanFeature;
  /**
   * Check only when the request turns something ON: body[field] === true (field defaults to "enabled").
   * Turning off or saving other settings is always allowed.
   */
  onlyWhenEnabling?: boolean | string;
};

/**
 * Route needs a plan feature, when PLAN_FEATURE_ACCESS=true. Put it on routes that START something
 * (enable, create, run). Never on close, modify, cancel, disconnect, delete or read-only routes.
 * The class must already be guarded by AuthGuard (class-level guards run first).
 */
export function RequiresFeature(feature: PlanFeature, options: { onlyWhenEnabling?: boolean | string } = {}) {
  return applyDecorators(
    SetMetadata(FEATURE_KEY, { feature, onlyWhenEnabling: options.onlyWhenEnabling } satisfies FeatureRule),
    UseGuards(PlanFeatureGuard),
  );
}

@Injectable()
export class PlanFeatureGuard implements CanActivate {
  private readonly logger = new Logger(PlanFeatureGuard.name);
  private billing?: BillingService;

  constructor(
    private readonly reflector: Reflector,
    private readonly moduleRef: ModuleRef,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<FeatureRule | undefined>(FEATURE_KEY, context.getHandler());
    if (!rule) return true;
    const req = context.switchToHttp().getRequest<AuthenticatedRequest & { body?: Record<string, unknown> }>();
    const user = req.user;
    if (!user?.id || user.role === 'super_admin') return true;
    if (rule.onlyWhenEnabling) {
      const field = typeof rule.onlyWhenEnabling === 'string' ? rule.onlyWhenEnabling : 'enabled';
      if (req.body?.[field] !== true) return true;
    }

    // Resolved lazily so every feature module can use the guard without importing BillingModule.
    this.billing ??= this.moduleRef.get(BillingService, { strict: false });
    if (!this.billing.featureAccessEnforced()) return true;

    let allowed: boolean;
    try {
      allowed = await this.billing.hasFeature(user.id, rule.feature);
    } catch (error) {
      // Same policy as the automation gate: a billing lookup failure does not lock customers out.
      this.logger.warn(`Plan feature check failed for ${user.id}; allowing: ${error instanceof Error ? error.message : String(error)}`);
      return true;
    }
    if (allowed) return true;
    const label = PLAN_FEATURES.find((f) => f.key === rule.feature)?.label ?? rule.feature;
    throw new ForbiddenException({
      statusCode: 403,
      code: 'PLAN_FEATURE_REQUIRED',
      feature: rule.feature,
      message: `Your plan does not include ${label}. Upgrade or add it under Billing.`,
    });
  }
}
