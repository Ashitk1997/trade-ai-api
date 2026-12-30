import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../users/user.schema';
import { StrategyAccessSettings, StrategyAccessSettingsSchema } from './strategy-access.schema';
import { StrategyAccessService } from './strategy-access.service';

/** Global: alerts, auto trade and backtests ask it, in the API and in the India worker. Its addresses are in AccessApiModule. */
@Global()
@Module({
  imports: [MongooseModule.forFeature([
    { name: StrategyAccessSettings.name, schema: StrategyAccessSettingsSchema }, { name: User.name, schema: UserSchema },
  ])],
  providers: [StrategyAccessService],
  exports: [StrategyAccessService],
})
export class StrategyAccessModule {}
