import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Backtest, BacktestSchema, BacktestTrades, BacktestTradesSchema } from './backtest/backtest.schema';
import { UpstoxIndex } from './backtest/upstox-index';
import { BrokerRegistry } from './broker/broker.registry';
import { DhanAdapter } from './broker/dhan/dhan.adapter';
import { DhanInstruments } from './broker/dhan/dhan-instruments';
import {
  BrokerAccount, BrokerAccountSchema, BrokerLogin, BrokerLoginSchema, Deployment, DeploymentSchema, Trade, TradeSchema,
} from './engine/schemas';
import { INDIA_CONNECTION, IndiaDatabaseModule } from './india-database.module';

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
    ], INDIA_CONNECTION),
  ],
  providers: [DhanInstruments, DhanAdapter, BrokerRegistry, UpstoxIndex],
  exports: [MongooseModule, BrokerRegistry, UpstoxIndex],
})
export class IndiaCoreModule {}
