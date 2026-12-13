import { processHasRole } from '../modules/platform/process-roles';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { NewsImpactService } from './news-impact.service';
import { NewsNotificationService } from './news-notification.service';
import { NewsDynamicConfigService } from './news-dynamic-config.service';
import { EconomicNews } from './schemas/economic-news.schema';

@Injectable()
export class NewsAlertScheduler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectModel(EconomicNews.name) private readonly events: Model<EconomicNews>,
    private readonly impacts: NewsImpactService,
    private readonly notify: NewsNotificationService,
    private readonly dynamic: NewsDynamicConfigService,
  ) {}

  async onModuleInit() {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('signal-worker')) return;
    await this.schedule();
    void this.tick();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async schedule() {
    const timing = await this.dynamic.alertTiming();
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => void this.tick(), timing.schedulerMs);
    this.timer.unref();
  }

  private async tick() {
    const timing = await this.dynamic.alertTiming();
    const now = new Date();
    const leadMs = timing.approachMinutes * 60_000;
    const slackMs = timing.approachSlackMinutes * 60_000;
    const bandStart = new Date(now.getTime() + leadMs - slackMs);
    const bandEnd = new Date(now.getTime() + leadMs + slackMs);
    const approaching = await this.events
      .find({
        dateUtc: { $gte: bandStart, $lte: bandEnd },
        importance: { $in: ['HIGH', 'MEDIUM'] },
      })
      .lean()
      .exec();
    for (const row of approaching) {
      await this.notify.notifyApproaching(row);
    }

    const since = new Date(now.getTime() - timing.releaseLookbackMinutes * 60_000);
    const released = await this.events
      .find({
        dateUtc: { $gte: since, $lte: now },
        status: 'RELEASED',
      })
      .lean()
      .exec();
    for (const row of released) {
      await this.notify.notifyReleased(row);
      try {
        const impact = await this.impacts.analyzeEvent(row);
        await this.notify.notifyImpact(row.eventId, row.event, impact.goldDirection, impact.impactScore, {
          fundamentalAnalysis: impact.fundamentalAnalysis,
          marketConfirmation: impact.marketConfirmation,
          impactStrength: impact.impactStrength,
        });
      } catch {
        /* skip */
      }
    }
  }
}