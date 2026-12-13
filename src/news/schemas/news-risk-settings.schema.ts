import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type NewsStalePolicy = 'block' | 'warn' | 'allow';

export type NewsRiskSettingsDocument = HydratedDocument<NewsRiskSettings>;

@Schema({ collection: 'news_risk_settings', timestamps: true })
export class NewsRiskSettings {
  @Prop({ type: Types.ObjectId, required: true, unique: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ default: false })
  filterEnabled!: boolean;

  @Prop({ default: false })
  blockManualDuringNews!: boolean;

  @Prop({ default: true })
  spreadCheckEnabled!: boolean;

  /** Max ask−bid (price units) for XAUUSD auto entries — e.g. 0.85 */
  @Prop({ default: 0.85 })
  maxSpreadPrice!: number;

  @Prop({ default: true })
  volatilityCheckEnabled!: boolean;

  /** Recent 3×5m move vs prior baseline — block if ratio exceeds this */
  @Prop({ default: 2.5 })
  maxVolatilityRangeRatio!: number;

  @Prop({ default: true })
  newsTelegramAlerts!: boolean;

  /** Delivery group from Telegram group signals (else TELEGRAM_CHAT_ID). */
  @Prop({ type: String })
  telegramChatId?: string;

  @Prop({ default: false })
  manualOverrideActive!: boolean;

  @Prop({ type: Date })
  manualOverrideUntil?: Date;

  @Prop({ type: String, default: 'block', enum: ['block', 'warn', 'allow'] })
  stalePolicy!: NewsStalePolicy;

  @Prop({
    type: {
      DEFAULT_HIGH: { beforeMinutes: Number, afterMinutes: Number, enabled: Boolean },
      CPI: { beforeMinutes: Number, afterMinutes: Number, enabled: Boolean },
      NFP: { beforeMinutes: Number, afterMinutes: Number, enabled: Boolean },
      FOMC: { beforeMinutes: Number, afterMinutes: Number, enabled: Boolean },
    },
    default: () => ({
      DEFAULT_HIGH: { beforeMinutes: 15, afterMinutes: 15, enabled: true },
      CPI: { beforeMinutes: 15, afterMinutes: 15, enabled: true },
      NFP: { beforeMinutes: 15, afterMinutes: 15, enabled: true },
      FOMC: { beforeMinutes: 30, afterMinutes: 30, enabled: true },
    }),
  })
  windows!: Record<
    string,
    { beforeMinutes: number; afterMinutes: number; enabled: boolean }
  >;
}

export const NewsRiskSettingsSchema = SchemaFactory.createForClass(NewsRiskSettings);