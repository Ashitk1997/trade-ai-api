import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type SymbolSettingsDocument = HydratedDocument<SymbolSettings>;

/** Owner's master symbol list. One document, key "global". */
@Schema({ collection: 'symbol_settings', timestamps: true })
export class SymbolSettings {
  @Prop({ required: true, unique: true, default: 'global' })
  key!: string;

  @Prop({
    type: [{ _id: false, symbol: { type: String, required: true }, enabled: { type: Boolean, required: true } }],
    default: [],
  })
  symbols!: Array<{ symbol: string; enabled: boolean }>;

  @Prop()
  updatedBy?: string;
}

export const SymbolSettingsSchema = SchemaFactory.createForClass(SymbolSettings);
