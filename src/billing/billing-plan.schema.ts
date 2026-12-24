import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import type { PlanKind } from './plan-features';
import type { PlanId } from './subscription.schema';

export type BillingPlanDocument = HydratedDocument<BillingPlanRecord>;

@Schema({ timestamps: true, collection: 'billing_plans' })
export class BillingPlanRecord {
  @Prop({ required: true, unique: true, trim: true, index: true })
  planId!: PlanId;

  /** plan: a customer has exactly one. addon: bought on top of a plan. */
  @Prop({ type: String, enum: ['plan', 'addon'], default: 'plan' })
  kind!: PlanKind;

  /** Feature keys this plan grants (see plan-features.ts). Missing = every feature, as before. */
  @Prop({ type: [String], default: undefined })
  featureAccess?: string[];

  @Prop({ required: true, trim: true })
  name!: string;

  /** Price in ₹ per period (before GST). */
  @Prop({ required: true, default: 0, min: 0 })
  priceMonthlyInr!: number;

  @Prop({ required: true, default: 1, min: 0 })
  mt5Accounts!: number;

  @Prop({ required: true, default: 3, min: 0 })
  strategies!: number;

  /** Marketing bullet points shown on the pricing card. */
  @Prop({ type: [String], default: [] })
  features!: string[];

  @Prop({ default: false })
  highlighted!: boolean;

  @Prop({ default: 0 })
  sortOrder!: number;

  @Prop({ default: true })
  active!: boolean;

  @Prop({ required: true, enum: ['market_days', 'calendar_month'], default: 'calendar_month' })
  periodType!: 'market_days' | 'calendar_month';

  @Prop({ default: 0, min: 0 })
  marketDaysInPeriod!: number;

  /**
   * Given automatically to every new customer (at most one plan). Never sold on the Billing page;
   * the owner can still assign it. When no plan has it, new customers get the Starter trial.
   */
  @Prop({ default: false })
  defaultForNewCustomers!: boolean;

  /** Features added to this stored row once by an update (see upsertCatalogPlans), so an owner who removes one keeps it removed. */
  @Prop({ type: [String], default: undefined })
  seededFeatures?: string[];
}

export const BillingPlanSchema = SchemaFactory.createForClass(BillingPlanRecord);