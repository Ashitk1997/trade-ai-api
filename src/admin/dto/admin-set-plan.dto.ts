import { IsString, Matches } from 'class-validator';
import { PLAN_ID_PATTERN } from '../../billing/plan-features';
import { PlanId } from '../../billing/subscription.schema';

export class AdminSetPlanDto {
  /** Any active plan (selectPlan refuses add-ons and hidden plans). */
  @IsString()
  @Matches(PLAN_ID_PATTERN)
  planId!: PlanId;
}