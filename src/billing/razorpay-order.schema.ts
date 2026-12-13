import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { PlanId } from './subscription.schema';
import { InvoiceTax, InvoiceTaxSchema } from './invoice.schema';

export type RazorpayOrderStatus = 'created' | 'paid';

export type RazorpayOrderDocument = HydratedDocument<RazorpayOrder>;

/** One Razorpay order per checkout attempt. The amount is fixed here, so the client cannot change it. */
@Schema({ timestamps: true, collection: 'razorpay_orders' })
export class RazorpayOrder {
  @Prop({ required: true, unique: true, trim: true })
  orderId!: string;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  userId!: Types.ObjectId;

  @Prop({ required: true, trim: true, lowercase: true })
  userEmail!: string;

  @Prop({ required: true, trim: true })
  planId!: PlanId;

  @Prop({ type: String, enum: ['plan', 'addon'], default: 'plan' })
  kind!: 'plan' | 'addon';


  @Prop({ required: true })
  amountInr!: number;

  /** Amount in paise, as sent to Razorpay. */
  @Prop({ required: true, min: 100 })
  amountPaise!: number;

  /** GST charged (amountInr is then the total incl. GST). Missing = no GST. */
  @Prop({ type: InvoiceTaxSchema })
  tax?: InvoiceTax;

  @Prop({ required: true, default: 'INR' })
  currency!: string;

  @Prop({ required: true, enum: ['created', 'paid'], default: 'created', index: true })
  status!: RazorpayOrderStatus;

  @Prop({ trim: true })
  paymentId?: string;

  @Prop()
  paidAt?: Date;

  /** web: modal in the website. mobile: hosted page in the app's in-app browser. */
  @Prop({ type: String, enum: ['web', 'mobile'], default: 'web' })
  channel!: 'web' | 'mobile';

  /** Mobile only: deep link the hosted page returns to (tradeaimobile:// or Expo Go exp://). */
  @Prop({ trim: true })
  returnUrl?: string;
}

export const RazorpayOrderSchema = SchemaFactory.createForClass(RazorpayOrder);
