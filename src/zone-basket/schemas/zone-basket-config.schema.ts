import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type ZoneBasketConfigDocument = HydratedDocument<ZoneBasketConfigRecord>;

@Schema({ collection: 'zone_basket_configs', timestamps: true })
export class ZoneBasketConfigRecord {
  @Prop({ type: Types.ObjectId, required: true, unique: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ default: false })
  enabled!: boolean;

  @Prop({ default: 'XAUUSD' })
  symbol!: string;
}

export const ZoneBasketConfigSchema = SchemaFactory.createForClass(ZoneBasketConfigRecord);