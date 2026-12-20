import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CandlestickStrategyId, CandlestickTimeframe } from '../candlestick-strategy.types';

export type CandlestickStrategyConfigDocument = HydratedDocument<CandlestickStrategyConfigRecord>;

@Schema({ collection: 'candlestick_strategy_configs', timestamps: true })
export class CandlestickStrategyConfigRecord {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ required: true, index: true })
  strategyId!: CandlestickStrategyId;

  @Prop({ default: false })
  enabled!: boolean;

  @Prop({ default: 'XAUUSD', index: true })
  symbol!: string;

  @Prop({ default: '15M' })
  timeframe!: CandlestickTimeframe;

  @Prop()
  broker?: string;

  @Prop({ default: 'BREAKOUT', enum: ['BREAKOUT', 'RETEST'] })
  entryMode!: 'BREAKOUT' | 'RETEST';

  @Prop()
  pipSizeOverride?: number;

  @Prop({ default: 2 })
  swingLeftBars!: number;

  @Prop({ default: 2 })
  swingRightBars!: number;

  @Prop({ default: 0.5 })
  minimumRiskReward!: number;

  @Prop()
  telegramChatId?: string;

  @Prop({ default: true })
  notificationsEnabled!: boolean;

  @Prop({ default: true })
  notifyPatternDetected!: boolean;

  @Prop({ default: true })
  notifyConfirmed!: boolean;

  @Prop({ default: true })
  notifyEntry!: boolean;

  @Prop({ default: true })
  notifyTpSl!: boolean;

  @Prop({ default: false })
  optionalBos!: boolean;

  @Prop({ default: false })
  optionalFvg!: boolean;

  @Prop({ default: false })
  optionalVolume!: boolean;

  @Prop({ default: false })
  optionalEma!: boolean;

  @Prop({ default: false })
  optionalAtrSlBuffer!: boolean;

  @Prop()
  atrSlMultiplier?: number;

  @Prop()
  accountId?: string;

  @Prop({ default: false })
  mt5AutoTradeEnabled!: boolean;

  @Prop({ default: 0.01 })
  mt5Volume!: number;

  /** Moved to Forex Strategies alerts (forex_alert_settings) and switched off here, so it never alerts twice. */
  @Prop({ default: false })
  forexAlertsMigrated!: boolean;
}

export const CandlestickStrategyConfigSchema = SchemaFactory.createForClass(CandlestickStrategyConfigRecord);
CandlestickStrategyConfigSchema.index({ ownerId: 1, strategyId: 1 }, { unique: true });