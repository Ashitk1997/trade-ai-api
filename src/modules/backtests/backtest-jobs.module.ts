import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../../auth/auth.module';
import { StrategiesModule } from '../../strategies/strategies.module';
import { BacktestJob, BacktestJobSchema } from './backtest-job.schema';
import { BacktestJobsController } from './backtest-jobs.controller';
import { BacktestJobsService } from './backtest-jobs.service';

@Module({
  imports: [AuthModule, StrategiesModule, MongooseModule.forFeature([{ name: BacktestJob.name, schema: BacktestJobSchema }])],
  controllers: [BacktestJobsController],
  providers: [BacktestJobsService],
})
export class BacktestJobsModule {}
