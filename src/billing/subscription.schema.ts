import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type SubscriptionDocument = HydratedDocument<Subscription>;

/** The three original plans; payment gateways (Stripe, Razorpay, …) sell only these. */
export type SubscriptionPlanId = 'starter' | 'pro' | 'nexus';
export const LEGACY_PLAN_IDS: SubscriptionPlanId[] = ['starter', 'pro', 'nexus'];
export function isLegacyPlanId(value: unknown): value is SubscriptionPlanId {
  return typeof value === 'string' && (LEGACY_PLAN_IDS as string[]).includes(value);
}

/** Any plan in billing_plans (legacy ids or one the owner created). */
export type PlanId = string;

export type SubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'canceled';

@Schema({ _id: false })
export class SubscriptionAddon {
  @Prop({ required: true, trim: true })
  planId!: string;

  @Prop({ required: true })
  currentPeriodEnd!: Date;

  @Prop({ type: String, required: true, enum: ['payment', 'admin', 'trial'] })
  source!: 'payment' | 'admin' | 'trial';

  @Prop()
  grantedAt?: Date;

  /**
   * A paid add-on pauses while the customer has no active paid plan: currentPeriodEnd is set to the
   * moment it paused and the time that was left is kept here, to be given back when a plan is active again.
   */
  @Prop({ min: 0 })
  pausedRemainingMs?: number;

  @Prop()
  pausedAt?: Date;
}
export const SubscriptionAddonSchema = SchemaFactory.createForClass(SubscriptionAddon);

@Schema({ timestamps: true, collection: 'subscriptions' })
export class Subscription {
  @Prop({ type: Types.ObjectId, required: true, unique: true, index: true })
  userId!: Types.ObjectId;

  @Prop({ required: true, trim: true, default: 'starter' })
  planId!: PlanId;

  @Prop({ required: true, enum: ['trialing', 'active', 'past_due', 'canceled'], default: 'trialing' })
  status!: SubscriptionStatus;

  @Prop()
  currentPeriodEnd?: Date;

  /** When the Starter market-day trial clock started (IST market-open days only). */
  @Prop()
  trialStartedAt?: Date;

  @Prop({ default: 5, min: 0 })
  trialMarketDaysTotal!: number;

  @Prop({ default: 0 })
  mt5AccountLimit!: number;

  @Prop({ default: 0 })
  activeStrategyLimit!: number;

  @Prop({ trim: true })
  stripeCustomerId?: string;

  /** Add-ons on top of the plan (e.g. Telegram auto-trade). Active while currentPeriodEnd is in the future. */
  @Prop({ type: [SubscriptionAddonSchema], default: [] })
  addons!: SubscriptionAddon[];
}

export const SubscriptionSchema = SchemaFactory.createForClass(Subscription);