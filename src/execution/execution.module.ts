import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { BrokersModule } from '../brokers/brokers.module';
import { RiskModule } from '../risk/risk.module';
import { ExecutionController } from './execution.controller';
import { ExecutionJob, ExecutionJobSchema } from './execution-job.schema';
import { ExecutionService } from './execution.service';

@Module({
  imports: [
    AuthModule,
    RiskModule,
    BrokersModule,
    MongooseModule.forFeature([
      { name: ExecutionJob.name, schema: ExecutionJobSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
    ]),
  ],
  controllers: [ExecutionController],
  providers: [ExecutionService],
  exports: [ExecutionService],
})
export class ExecutionModule {}
