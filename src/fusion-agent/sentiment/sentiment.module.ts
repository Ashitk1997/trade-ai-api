import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { FusionAgentSentimentController } from './sentiment.controller';
import { TechnicalSentimentService } from './technical-sentiment.service';
import { NewsSentimentService } from './news-sentiment.service';
import { SocialSentimentService } from './social-sentiment.service';
import { FusionService } from './fusion.service';
import { FusionAgentMarketDataModule } from '../market-data/market-data.module';
import { FusionAgentSettingsModule } from '../settings/settings.module';
import { FusionAgentStrategiesModule } from '../strategies/strategies.module';
import { FusionAgentLlmModule } from '../llm/llm.module';

@Module({
  imports: [
    AuthModule,
    FusionAgentMarketDataModule,
    FusionAgentSettingsModule,
    FusionAgentStrategiesModule,
    FusionAgentLlmModule,
  ],
  controllers: [FusionAgentSentimentController],
  providers: [TechnicalSentimentService, NewsSentimentService, SocialSentimentService, FusionService],
  exports: [FusionService, NewsSentimentService],
})
export class FusionAgentSentimentModule {}