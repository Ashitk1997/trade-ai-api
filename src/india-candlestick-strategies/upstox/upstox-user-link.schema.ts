import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type UpstoxUserLinkDocument = HydratedDocument<UpstoxUserLinkRecord>;

@Schema({ collection: 'upstox_user_links', timestamps: true })
export class UpstoxUserLinkRecord {
  @Prop({ type: Types.ObjectId, required: true, unique: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true })
  accessTokenCiphertext!: string;

  @Prop({ required: true })
  accessTokenIv!: string;

  @Prop({ required: true })
  accessTokenAuthTag!: string;

  @Prop({ default: 'connected', enum: ['connected', 'disconnected'] })
  status!: 'connected' | 'disconnected';

  @Prop()
  lastError?: string;

  @Prop()
  connectedAt?: Date;

  @Prop()
  profileName?: string;
}

export const UpstoxUserLinkSchema = SchemaFactory.createForClass(UpstoxUserLinkRecord);