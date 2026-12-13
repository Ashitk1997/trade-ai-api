import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type AccountSyncLogDocument = HydratedDocument<AccountSyncLog>;

@Schema({ timestamps: true, collection: 'account_sync_logs' })
export class AccountSyncLog {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  accountId!: Types.ObjectId;

  @Prop({ required: true, trim: true })
  terminalId!: string;

  @Prop({ required: true })
  startedAt!: Date;

  @Prop()
  completedAt?: Date;

  @Prop({ required: true, enum: ['STARTED', 'SUCCESS', 'FAILED'], default: 'STARTED' })
  status!: 'STARTED' | 'SUCCESS' | 'FAILED';

  @Prop()
  openPositions?: number;

  @Prop()
  pendingOrders?: number;

  @Prop()
  reason?: string;

  @Prop()
  errorMessage?: string;
}

export const AccountSyncLogSchema = SchemaFactory.createForClass(AccountSyncLog);
AccountSyncLogSchema.index({ accountId: 1, startedAt: -1 });
AccountSyncLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });