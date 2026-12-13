import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type AdminAuditDocument = HydratedDocument<AdminAudit>;

@Schema({ timestamps: true, collection: 'admin_audit_logs' })
export class AdminAudit {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  actorUserId!: Types.ObjectId;

  @Prop({ required: true, trim: true })
  action!: string;

  @Prop({ type: Types.ObjectId, index: true })
  targetUserId?: Types.ObjectId;

  @Prop({ type: Object })
  details?: Record<string, unknown>;
}

export const AdminAuditSchema = SchemaFactory.createForClass(AdminAudit);
AdminAuditSchema.index({ createdAt: -1 });