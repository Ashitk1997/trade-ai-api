import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { PlanId } from './subscription.schema';

export type PaymentRequestStatus = 'pending' | 'approved' | 'rejected';

export type PaymentRequestDocument = HydratedDocument<PaymentRequest>;

@Schema({ timestamps: true, collection: 'payment_requests' })
export class PaymentRequest {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  userId!: Types.ObjectId;

  @Prop({ required: true, trim: true, lowercase: true })
  userEmail!: string;

  @Prop({ required: true, trim: true })
  planId!: PlanId;

  /** plan or addon, copied from the catalog when the request is made. Missing on old rows = plan. */
  @Prop({ type: String, enum: ['plan', 'addon'], default: 'plan' })
  kind!: 'plan' | 'addon';

  @Prop({ required: true })
  amountUsd!: number;

  @Prop({ required: true })
  amountInr!: number;

  @Prop({ required: true, trim: true })
  payerName!: string;

  @Prop({ required: true, trim: true, index: true })
  utr!: string;

  @Prop({ required: true })
  screenshotDataUrl!: string;

  @Prop({ required: true, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true })
  status!: PaymentRequestStatus;

  @Prop({ trim: true })
  reviewNote?: string;

  @Prop({ type: Types.ObjectId })
  reviewedByUserId?: Types.ObjectId;

  @Prop()
  reviewedAt?: Date;
}

export const PaymentRequestSchema = SchemaFactory.createForClass(PaymentRequest);
PaymentRequestSchema.index({ userId: 1, status: 1, planId: 1 });