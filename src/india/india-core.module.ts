import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BrokerRegistry } from './broker/broker.registry';
import { DhanAdapter } from './broker/dhan/dhan.adapter';
import { DhanInstruments } from './broker/dhan/dhan-instruments';
import { BrokerAccount, BrokerAccountSchema, Deployment, DeploymentSchema, Trade, TradeSchema } from './engine/schemas';
import { INDIA_CONNECTION, IndiaDatabaseModule } from './india-database.module';

/** Database models and brokers, used by both the API and the worker. */
@Module({
  imports: [
    IndiaDatabaseModule,
    MongooseModule.forFeature([
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: Deployment.name, schema: DeploymentSchema },
      { name: Trade.name, schema: TradeSchema },
    ], INDIA_CONNECTION),
  ],
  providers: [DhanInstruments, DhanAdapter, BrokerRegistry],
  exports: [MongooseModule, BrokerRegistry],
})
export class IndiaCoreModule {}
