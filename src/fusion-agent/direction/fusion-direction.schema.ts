import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type FusionDirectionDocument = HydratedDocument<FusionDirection>;

/** Last Fusion score per owner + symbol key (see fusion-direction.util.ts). Written by the Fusion agent run. */
@Schema({ timestamps: true, collection: 'fusion_directions' })
export class FusionDirection {
  @Prop({ required: true, index: true })
  ownerId!: string;

  @Prop({ required: true, trim: true, maxlength: 32 })
  symbol!: string;

  /** −10 (SELL) … +10 (BUY). */
  @Prop({ required: true })
  score!: number;

  @Prop({ required: true })
  evaluatedAt!: Date;
}

export const FusionDirectionSchema = SchemaFactory.createForClass(FusionDirection);
FusionDirectionSchema.index({ ownerId: 1, symbol: 1 }, { unique: true });
