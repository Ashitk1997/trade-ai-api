import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  AlertChannel, AlertChannelSchema, AlertSetting, AlertSettingSchema, AlertSignal, AlertSignalSchema,
} from './alerts/alert.schemas';
import { Backtest, BacktestSchema, BacktestTrades, BacktestTradesSchema } from './backtest/backtest.schema';
import { UpstoxIndex } from './backtest/upstox-index';
import { AngelOneAdapter } from './broker/angel/angel.adapter';
import { BrokerSetting, BrokerSettingSchema, BrokerSettingsService } from './broker/broker-settings';
import { BrokerRegistry } from './broker/broker.registry';
import { DhanAdapter } from './broker/dhan/dhan.adapter';
import { DhanInstruments } from './broker/dhan/dhan-instruments';
import { ZerodhaAdapter } from './broker/zerodha/zerodha.adapter';
import {
  BrokerAccount, BrokerAccountSchema, BrokerLogin, BrokerLoginSchema, Deployment, DeploymentSchema, Trade, TradeSchema,
} from './engine/schemas';
import {
  IndiaFusionBacktest, IndiaFusionBacktestSchema, IndiaFusionSetting, IndiaFusionSettingSchema, IndiaFusionSnapshot, IndiaFusionSnapshotSchema,
  IndiaFusionTrade, IndiaFusionTradeSchema,
} from './fusion/fusion.schema';
import { INDIA_CONNECTION, IndiaDatabaseModule } from './india-database.module';
import { STOCK_MODELS } from './stocks/stock.schemas';

/** Database models and brokers, used by both the API and the worker. */
@Module({
  imports: [
    IndiaDatabaseModule,
    MongooseModule.forFeature([
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: BrokerLogin.name, schema: BrokerLoginSchema },
      { name: Deployment.name, schema: DeploymentSchema },
      { name: Trade.name, schema: TradeSchema },
      { name: Backtest.name, schema: BacktestSchema },
      { name: BacktestTrades.name, schema: BacktestTradesSchema },
      { name: AlertChannel.name, schema: AlertChannelSchema },
      { name: AlertSetting.name, schema: AlertSettingSchema },
      { name: AlertSignal.name, schema: AlertSignalSchema },
      { name: BrokerSetting.name, schema: BrokerSettingSchema },
      { name: IndiaFusionSetting.name, schema: IndiaFusionSettingSchema },
      { name: IndiaFusionSnapshot.name, schema: IndiaFusionSnapshotSchema },
      { name: IndiaFusionTrade.name, schema: IndiaFusionTradeSchema },
      { name: IndiaFusionBacktest.name, schema: IndiaFusionBacktestSchema },
      ...STOCK_MODELS,
    ], INDIA_CONNECTION),
  ],
  providers: [BrokerSettingsService, DhanInstruments, DhanAdapter, ZerodhaAdapter, AngelOneAdapter, BrokerRegistry, UpstoxIndex],
  exports: [MongooseModule, BrokerRegistry, UpstoxIndex],
})
export class IndiaCoreModule {}
