import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * Company-side MRPC cost tracking (AshnikTech pays MRPC). Kept separate from customer
 * subscription revenue (`subscriptions`, `payment_requests`), which is never mixed in here.
 */

export const COMPANY_WALLET_KEY = 'mrpc';

@Schema({ timestamps: true, collection: 'companyWallets' })
export class CompanyWallet {
  @Prop({ required: true, unique: true, trim: true })
  key!: string;

  @Prop({ required: true, default: 'USD', uppercase: true, trim: true, maxlength: 8 })
  currency!: string;

  /** Balance read from the provider by an admin. The provider is the source of truth. */
  @Prop()
  providerReportedBalance?: number;

  @Prop({ type: Date })
  providerBalanceAsOf?: Date;

  /** Estimated provider price per connected terminal-hour, used for internal estimates only. */
  @Prop({ required: true, default: 0, min: 0 })
  ratePerTerminalHour!: number;

  @Prop({ required: true, default: 0, min: 0 })
  lowBalanceThreshold!: number;

  /** Accepted reconciliation variance ratio (0.05 = 5 %). */
  @Prop({ required: true, default: 0.05, min: 0, max: 1 })
  reconciliationTolerance!: number;

  /**
   * Recorded for completeness. Nothing in the system recharges automatically; there is no provider
   * API for it in this codebase. Changing this flag does not enable any payment.
   */
  @Prop({ required: true, default: false })
  autoRechargeAuthorized!: boolean;

  @Prop({ type: Date })
  lastLowBalanceAlertAt?: Date;
}
export type CompanyWalletDocument = HydratedDocument<CompanyWallet>;
export const CompanyWalletSchema = SchemaFactory.createForClass(CompanyWallet);

@Schema({ timestamps: true, collection: 'mrpcRecharges' })
export class MrpcRecharge {
  @Prop({ required: true, min: 0.01 })
  amount!: number;

  @Prop({ required: true, uppercase: true, trim: true, maxlength: 8 })
  currency!: string;

  @Prop({ type: Date, required: true })
  paidAt!: Date;

  @Prop({ trim: true, maxlength: 120 })
  reference?: string;

  @Prop({ trim: true, maxlength: 40 })
  method?: string;

  @Prop({ trim: true, maxlength: 500 })
  note?: string;

  @Prop({ type: Types.ObjectId, required: true })
  recordedBy!: Types.ObjectId;
}
export type MrpcRechargeDocument = HydratedDocument<MrpcRecharge>;
export const MrpcRechargeSchema = SchemaFactory.createForClass(MrpcRecharge);
MrpcRechargeSchema.index({ paidAt: -1 });
MrpcRechargeSchema.index({ reference: 1 }, { unique: true, partialFilterExpression: { reference: { $type: 'string' } } });

export type LedgerEntryType = 'recharge' | 'provider_charge' | 'adjustment';

/** Append-only. Corrections are new `adjustment` entries, never edits. */
@Schema({ timestamps: true, collection: 'billingLedger' })
export class BillingLedgerEntry {
  @Prop({ type: String, required: true, enum: ['recharge', 'provider_charge', 'adjustment'] })
  type!: LedgerEntryType;

  /** Signed: credit (+) adds to the MRPC wallet, debit (−) is money spent at the provider. */
  @Prop({ required: true })
  amount!: number;

  @Prop({ required: true, uppercase: true, trim: true, maxlength: 8 })
  currency!: string;

  @Prop({ trim: true, maxlength: 7 })
  month?: string;

  @Prop({ type: Types.ObjectId })
  refId?: Types.ObjectId;

  @Prop({ trim: true, maxlength: 500 })
  note?: string;

  @Prop({ type: Types.ObjectId, required: true })
  createdBy!: Types.ObjectId;
}
export type BillingLedgerEntryDocument = HydratedDocument<BillingLedgerEntry>;
export const BillingLedgerEntrySchema = SchemaFactory.createForClass(BillingLedgerEntry);
BillingLedgerEntrySchema.index({ createdAt: -1 });
BillingLedgerEntrySchema.index({ type: 1, month: 1 });

@Schema({ timestamps: true, collection: 'usageReconciliations' })
export class UsageReconciliation {
  @Prop({ required: true, unique: true, trim: true, maxlength: 7 })
  month!: string;

  @Prop({ required: true, uppercase: true, trim: true, maxlength: 8 })
  currency!: string;

  @Prop({ required: true, min: 0 })
  estimatedHours!: number;

  @Prop({ required: true, min: 0 })
  ratePerTerminalHour!: number;

  @Prop({ required: true, min: 0 })
  estimatedCost!: number;

  @Prop({ required: true, min: 0 })
  providerReportedCost!: number;

  @Prop({ min: 0 })
  providerReportedHours?: number;

  @Prop({ required: true })
  variance!: number;

  @Prop({ required: true, min: 0 })
  varianceRatio!: number;

  @Prop({ required: true })
  withinTolerance!: boolean;

  @Prop({ trim: true, maxlength: 1000 })
  notes?: string;

  @Prop({ type: Types.ObjectId, required: true })
  reconciledBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId })
  ledgerEntryId?: Types.ObjectId;
}
export type UsageReconciliationDocument = HydratedDocument<UsageReconciliation>;
export const UsageReconciliationSchema = SchemaFactory.createForClass(UsageReconciliation);
