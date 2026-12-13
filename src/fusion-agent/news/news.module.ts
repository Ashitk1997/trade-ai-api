import { Module, forwardRef } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { MongooseModule } from '@nestjs/mongoose';
import { FusionAgentNewsController } from './news.controller';
import { NewsService } from './news.service';
import { NewsEvent, NewsEventSchema } from './schemas/news-event.schema';
import { FfCalendarEventDoc, FfCalendarEventSchema } from './schemas/calendar-event.schema';
import { CalendarService } from './calendar.service';
import { FusionAgentNewsScheduler } from './news.scheduler';
import { FusionAgentSentimentModule } from '../sentiment/sentiment.module';
import { FusionAgentAlertsModule } from '../alerts/alerts.module';
import { FusionAgentSettingsModule } from '../settings/settings.module';
import { FusionAgentMarketDataModule } from '../market-data/market-data.module';
import { IntelCautionService } from './intel-caution.service';

@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: NewsEvent.name, schema: NewsEventSchema },
      { name: FfCalendarEventDoc.name, schema: FfCalendarEventSchema },
    ]),
    FusionAgentSentimentModule,
    FusionAgentSettingsModule,
    FusionAgentMarketDataModule,
    forwardRef(() => FusionAgentAlertsModule),
  ],
  controllers: [FusionAgentNewsController],
  providers: [NewsService, CalendarService, FusionAgentNewsScheduler, IntelCautionService],
  exports: [NewsService],
})
export class FusionAgentNewsModule {}