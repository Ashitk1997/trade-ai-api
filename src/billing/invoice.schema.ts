import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';

@Schema({ _id: false })
export class InvoiceSeller {
  @Prop({ default: '' }) name!: string;
  @Prop({ default: '' }) address!: string;
  @Prop({ default: '' }) email!: string;
  @Prop({ default: '' }) phone!: string;
  @Prop({ default: '' }) pan!: string;
  @Prop({ default: '' }) footer!: string;
}
const InvoiceSellerSchema = SchemaFactory.createForClass(InvoiceSeller);

/**
 * One invoice / payment receipt (no GST). Created when the owner approves a UPI payment,
 * or as a ₹0 "complimentary" invoice when the owner grants days or an add-on.
 * The seller details are copied in, so later settings changes never alter an issued invoice.
 */
@Schema({ timestamps: true, collection: 'invoices' })
export class Invoice {
  /** e.g. TNA/2026-27/0001 — sequential per Indian financial year (April–March). */
  @Prop({ required: true, unique: true })
  invoiceNo!: string;

  @Prop({ required: true })
  financialYear!: string;

  @Prop({ required: true })
  seq!: number;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  userId!: Types.ObjectId;

  @Prop({ required: true })
  customerName!: string;

  @Prop({ required: true, lowercase: true, trim: true })
  customerEmail!: string;

  @Prop({ type: String, enum: ['plan', 'addon'], required: true })
  kind!: 'plan' | 'addon';

  @Prop({ required: true })
  planId!: string;

  @Prop({ required: true })
  description!: string;

  @Prop() periodStart?: Date;
  @Prop() periodEnd?: Date;

  @Prop({ required: true, min: 0 })
  amountInr!: number;

  @Prop({ required: true, min: 0 })
  amountUsd!: number;

  @Prop({ type: String, enum: ['upi', 'complimentary'], required: true })
  method!: 'upi' | 'complimentary';

  @Prop({ type: String, enum: ['payment', 'owner_grant'], required: true, index: true })
  source!: 'payment' | 'owner_grant';

  /** Idempotency key: `payment:<requestId>` for payments, `grant:<auditId-like>` for grants. */
  @Prop({ required: true, unique: true })
  sourceKey!: string;

  @Prop({ type: Types.ObjectId })
  paymentRequestId?: Types.ObjectId;

  @Prop() utr?: string;
  @Prop() payerName?: string;

  @Prop({ required: true, index: true })
  issuedAt!: Date;

  @Prop({ type: InvoiceSellerSchema, required: true })
  seller!: InvoiceSeller;

  @Prop() note?: string;
}

export const InvoiceSchema = SchemaFactory.createForClass(Invoice);
InvoiceSchema.index({ userId: 1, issuedAt: -1 });

/** Atomic per-year counter for invoice numbers. */
@Schema({ collection: 'invoice_counters', versionKey: false })
export class InvoiceCounter {
  @Prop({ type: String, required: true })
  _id!: string;

  @Prop({ required: true, default: 0 })
  seq!: number;
}
export const InvoiceCounterSchema = SchemaFactory.createForClass(InvoiceCounter);

/** Seller details printed on new invoices (one document, `_id: 'default'`). */
@Schema({ collection: 'invoice_settings', timestamps: true, versionKey: false })
export class InvoiceSettings {
  @Prop({ type: String, required: true })
  _id!: string;

  @Prop({ default: '' }) name!: string;
  @Prop({ default: '' }) address!: string;
  @Prop({ default: '' }) email!: string;
  @Prop({ default: '' }) phone!: string;
  @Prop({ default: '' }) pan!: string;
  @Prop({ default: '' }) footer!: string;
}
export const InvoiceSettingsSchema = SchemaFactory.createForClass(InvoiceSettings);
