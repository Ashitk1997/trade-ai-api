import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type PushDeviceDocument = HydratedDocument<PushDevice>;

export type PushPlatform = 'android' | 'ios' | 'web';

@Schema({ timestamps: true, collection: 'push_devices', versionKey: false })
export class PushDevice {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 512 })
  token!: string;

  @Prop({ required: true, enum: ['android', 'ios', 'web'] })
  platform!: PushPlatform;

  @Prop({ trim: true, maxlength: 120 })
  deviceId?: string;

  @Prop({ type: Date })
  lastSeenAt?: Date;
}

export const PushDeviceSchema = SchemaFactory.createForClass(PushDevice);
PushDeviceSchema.index({ ownerId: 1, token: 1 }, { unique: true });