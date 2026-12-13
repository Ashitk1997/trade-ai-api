import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type TelegramParserTemplateDocument = HydratedDocument<TelegramParserTemplate>;

@Schema({ _id: false })
export class TelegramParserRuleRow {
  @Prop({ required: true, enum: ['entry', 'sl', 'tp', 'symbol', 'side'] })
  role!: 'entry' | 'sl' | 'tp' | 'symbol' | 'side';

  @Prop({ type: [String], default: [] })
  label!: string[];
}
const TelegramParserRuleRowSchema = SchemaFactory.createForClass(TelegramParserRuleRow);

/** A message format taught by the user (full sample + the lines that matter). */
@Schema({ collection: 'telegram_parser_templates', timestamps: true })
export class TelegramParserTemplate {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 80 })
  name!: string;

  @Prop({ default: true })
  enabled!: boolean;

  /** Source groups this template reads. Empty = every group. */
  @Prop({ type: [String], default: [] })
  groupIds!: string[];

  /** Used when the message has no symbol. */
  @Prop({ trim: true, maxlength: 20 })
  defaultSymbol?: string;

  @Prop({ required: true, maxlength: 6000 })
  sampleMessage!: string;

  @Prop({ required: true, maxlength: 3000 })
  selectedText!: string;

  /** Role per selected line as saved (null = guessed). */
  @Prop({ type: [String], default: [] })
  lineRoles!: Array<string | null>;

  @Prop({ type: [TelegramParserRuleRowSchema], default: [] })
  rules!: TelegramParserRuleRow[];
}

export const TelegramParserTemplateSchema = SchemaFactory.createForClass(TelegramParserTemplate);
