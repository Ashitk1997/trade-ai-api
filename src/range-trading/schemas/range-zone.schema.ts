import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type RangeZoneDocument = HydratedDocument<RangeZoneRecord>;

@Schema({ collection: 'range_zones', timestamps: true })
export class RangeZoneRecord {
  @Prop({ type: Types.ObjectId, index: true })
  ownerId?: Types.ObjectId;

  @Prop({ required: true, index: true })
  symbol!: string;

  @Prop({ required: true, unique: true, index: true })
  zoneId!: string;

  @Prop({ required: true })
  support!: number;

  @Prop({ required: true })
  resistance!: number;

  @Prop({ required: true })
  atr!: number;

  @Prop({ required: true })
  fromTime!: number;

  @Prop({ required: true })
  toTime!: number;

  @Prop({ required: true, enum: ['ACTIVE', 'INVALIDATED', 'EXPIRED'], default: 'ACTIVE' })
  status!: 'ACTIVE' | 'INVALIDATED' | 'EXPIRED';

  @Prop({ default: 0 })
  tradesInZone!: number;
}

export const RangeZoneSchema = SchemaFactory.createForClass(RangeZoneRecord);
RangeZoneSchema.index({ symbol: 1, status: 1, updatedAt: -1 });
