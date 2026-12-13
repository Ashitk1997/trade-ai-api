import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { AlertEvent } from './schemas/alert-event.schema';
import { DailyReportRun } from './schemas/daily-report-run.schema';
import { TelegramService } from './telegram.service';
import { SettingsService } from '../settings/settings.service';
import { istYesterdayRange } from './alert-outcome.util';
import { renderDailyReportPng } from './daily-report-png';

@Injectable()
export class DailyReportService {
  private readonly logger = new Logger(DailyReportService.name);

  constructor(
    @InjectModel(AlertEvent.name) private readonly alertModel: Model<AlertEvent>,
    @InjectModel(DailyReportRun.name) private readonly runModel: Model<DailyReportRun>,
    private readonly telegram: TelegramService,
    private readonly settings: SettingsService,
    private readonly config: ConfigService,
  ) {}

  async sendYesterdayReport(force = false): Promise<{ sent: boolean; date: string; count: number }> {
    if (!this.config.get('TELEGRAM_BOT_TOKEN') || !this.telegram.configured) {
      return { sent: false, date: '', count: 0 };
    }

    const { start, end, label } = istYesterdayRange();
    if (!force) {
      const exists = await this.runModel.findOne({ istDate: label }).lean();
      if (exists) return { sent: false, date: label, count: exists.alertCount };
    }

    const rows = await this.alertModel
      .find({
        telegramSentAt: { $gte: start, $lt: end },
        decision: { $in: ['BUY', 'SELL'] },
      })
      .sort({ telegramSentAt: 1 })
      .lean();

    const lots = Number(this.config.get('REPORT_LOT_SIZE') ?? 0.01);
    const usdPerPoint = Number(this.config.get('REPORT_USD_PER_POINT') ?? 1);
    const inrRate = Number(this.config.get('REPORT_INR_RATE') ?? 84);

    const png = await renderDailyReportPng(rows, label, lots, usdPerPoint, inrRate);
    const caption = `📊 दैनिक alert report · ${label} (IST)\nSignals: ${rows.length} · Lots ${lots}`;
    const messageId = await this.telegram.sendPhotoPng(png, caption);

    await this.runModel.findOneAndUpdate(
      { istDate: label },
      { istDate: label, alertCount: rows.length, telegramMessageId: messageId ?? undefined },
      { upsert: true, returnDocument: 'after' },
    );

    this.logger.log(`Daily report PNG sent for ${label}, alerts=${rows.length}`);
    return { sent: true, date: label, count: rows.length };
  }
}