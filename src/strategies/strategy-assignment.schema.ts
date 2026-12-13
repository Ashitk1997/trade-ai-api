import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { TradingMode } from '../brokers/broker-account-controls';
import { STRATEGY_IDS, StrategyId } from './strategy.types';

export type StrategyAssignmentDocument = HydratedDocument<StrategyAssignment>;

@Schema({ _id: false })
export class AssignmentRiskConfig {
  @Prop({ required: true, min: 0.01, max: 5 })
  riskPercent!: number;

  @Prop({ required: true, min: 1, max: 100 })
  maxOpenPositions!: number;

  @Prop({ required: true, min: 1, max: 500 })
  maxDailyTrades!: number;

  @Prop({ required: true, min: 0, max: 1_000_000 })
  maxDailyLoss!: number;

  @Prop({ required: true, min: 0.01, max: 100 })
  maxSymbolExposureLots!: number;

  @Prop({ required: true, min: 0, max: 500 })
  maxSpreadPoints!: number;

  @Prop({ required: true })
  requireStopLoss!: boolean;

  @Prop({ required: true })
  requireTakeProfit!: boolean;
}

@Schema({ _id: false })
export class AssignmentExecutionConfig {
  @Prop({ required: true, min: 1, max: 2_147_483_646 })
  magicNumber!: number;

  @Prop({ required: true, min: 0, max: 500 })
  slippagePoints!: number;

  @Prop({ required: true, trim: true, maxlength: 31 })
  comment!: string;
}

const AssignmentRiskSchema = SchemaFactory.createForClass(AssignmentRiskConfig);
const AssignmentExecutionSchema = SchemaFactory.createForClass(AssignmentExecutionConfig);

@Schema({ timestamps: true, collection: 'strategyAssignments' })
export class StrategyAssignment {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  accountId!: Types.ObjectId;

  @Prop({ type: String, required: true, enum: STRATEGY_IDS })
  strategyKey!: StrategyId;

  @Prop({ required: true, min: 1 })
  strategyVersion!: number;

  @Prop({ default: false, required: true })
  enabled!: boolean;

  @Prop({ type: [String], required: true })
  symbols!: string[];

  @Prop({ type: [Number], required: true })
  timeframes!: number[];

  @Prop({ type: String, enum: ['PAPER_TRADING', 'LIVE'], default: 'PAPER_TRADING', required: true })
  tradingMode!: TradingMode;

  @Prop({ default: false, required: true })
  liveTradingEnabled!: boolean;

  @Prop({ type: AssignmentRiskSchema, required: true })
  risk!: AssignmentRiskConfig;

  @Prop({ type: AssignmentExecutionSchema, required: true })
  execution!: AssignmentExecutionConfig;
}

export const StrategyAssignmentSchema = SchemaFactory.createForClass(StrategyAssignment);
StrategyAssignmentSchema.index({ accountId: 1, strategyKey: 1 }, { unique: true });
StrategyAssignmentSchema.index({ ownerId: 1, accountId: 1 });
StrategyAssignmentSchema.index({ strategyKey: 1, strategyVersion: 1 });
