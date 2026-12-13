import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type NewsGlobalSettingsDocument = HydratedDocument<NewsGlobalSettings>;

const windowShape = {
  beforeMinutes: { type: Number, required: true },
  afterMinutes: { type: Number, required: true },
  enabled: { type: Boolean, required: true },
};

@Schema({ collection: 'news_global_settings', timestamps: true })
export class NewsGlobalSettings {
  @Prop({ required: true, unique: true, default: 'global' })
  key!: string;

  @Prop({
    type: {
      importance: Number,
      surprise: Number,
      historical: Number,
      dxy: Number,
      yield10y: Number,
      xauusd: Number,
    },
    default: () => ({
      importance: 0.25,
      surprise: 0.25,
      historical: 0.15,
      dxy: 0.15,
      yield10y: 0.1,
      xauusd: 0.1,
    }),
  })
  impactWeights!: Record<string, number>;

  @Prop({
    type: { lowMax: Number, mediumMax: Number, highMax: Number },
    default: () => ({ lowMax: 30, mediumMax: 60, highMax: 80 }),
  })
  strengthThresholds!: { lowMax: number; mediumMax: number; highMax: number };

  @Prop({ default: 3 })
  syncLookbackDays!: number;

  @Prop({ default: 14 })
  syncLookaheadDays!: number;

  @Prop({ default: 10 })
  alertApproachMinutes!: number;

  /** ± minutes around alertApproachMinutes when firing “approaching” Telegram alerts. */
  @Prop({ default: 2 })
  alertApproachSlackMinutes!: number;

  @Prop({ default: 12 })
  alertReleaseLookbackMinutes!: number;

  @Prop({ default: 30_000 })
  alertSchedulerMs!: number;

  @Prop({ default: 5 })
  marketConfirmMinMinutes!: number;

  @Prop({ default: 0.85 })
  defaultMaxSpreadPrice!: number;

  @Prop({ default: 2.5 })
  defaultMaxVolatilityRangeRatio!: number;

  @Prop({
    type: {
      DEFAULT_HIGH: windowShape,
      CPI: windowShape,
      NFP: windowShape,
      FOMC: windowShape,
    },
    default: () => ({
      DEFAULT_HIGH: { beforeMinutes: 15, afterMinutes: 15, enabled: true },
      CPI: { beforeMinutes: 15, afterMinutes: 15, enabled: true },
      NFP: { beforeMinutes: 15, afterMinutes: 15, enabled: true },
      FOMC: { beforeMinutes: 30, afterMinutes: 30, enabled: true },
    }),
  })
  defaultRiskWindows!: Record<string, { beforeMinutes: number; afterMinutes: number; enabled: boolean }>;

  @Prop({ type: [String], default: () => ['US'] })
  filterCountries!: string[];

  @Prop({ type: [String], default: () => ['USD'] })
  filterCurrencies!: string[];

  @Prop({ type: [String], default: () => ['HIGH', 'MEDIUM', 'LOW'] })
  syncImportanceLevels!: string[];

  @Prop({
    type: [String],
    default: () => [
      '\\bcpi\\b',
      'core cpi',
      '\\bnfp\\b',
      'non.?farm',
      '\\bfomc\\b',
      'jobless claims',
      'unemployment',
      'retail sales',
      '\\bgdp\\b',
      '\\bpce\\b',
      '\\bppi\\b',
      'ism manufacturing',
      'ism services',
      '\\bpowell\\b',
    ],
  })
  eventWatchPatterns!: string[];

  @Prop({ default: 'https://www.federalreserve.gov/feeds/press_monetary.xml' })
  fomcRssUrl!: string;

  @Prop({ default: 15 })
  fomcRssCacheMinutes!: number;

  @Prop({ default: true })
  blockLowImpactInDefaultWindow!: boolean;

  @Prop({ default: 90 })
  backtestDefaultDays!: number;

  @Prop({ default: 36 })
  fomcEventWindowHours!: number;
}

export const NewsGlobalSettingsSchema = SchemaFactory.createForClass(NewsGlobalSettings);