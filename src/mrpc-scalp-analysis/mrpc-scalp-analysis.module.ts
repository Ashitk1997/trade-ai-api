import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BrokersModule } from '../brokers/brokers.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { NewsModule } from '../news';
import { MrpcScalpAnalysisController } from './mrpc-scalp-analysis.controller';
import { MrpcScalpAnalysisService } from './mrpc-scalp-analysis.service';
import { MrpcScalpSignalRecord, MrpcScalpSignalSchema } from './schemas/mrpc-scalp-signal.schema';

@Module({
  imports: [
    AuthModule,
    BrokersModule,
    NewsModule,
    MongooseModule.forFeature([
      { name: MrpcScalpSignalRecord.name, schema: MrpcScalpSignalSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
    ]),
  ],
  controllers: [MrpcScalpAnalysisController],
  providers: [MrpcScalpAnalysisService],
  exports: [MrpcScalpAnalysisService],
})
export class MrpcScalpAnalysisModule {}