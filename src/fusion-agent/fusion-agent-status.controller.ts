import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { CandleRecord } from './market-data/schemas/candle.schema';
import { TradeJournalEntry } from './journal/schemas/trade-journal.schema';
import { AlertEvent } from './alerts/schemas/alert-event.schema';
import { LlmService } from './llm/llm.service';
import { defaultAlertTimeframes, defaultSymbols, defaultTimeframes } from './common/config.helpers';
import { AlertsService } from './alerts/alerts.service';
import { SettingsService } from './settings/settings.service';

@Controller('fusion-agent')
@UseGuards(AuthGuard)
export class FusionAgentStatusController {
  constructor(
    private readonly config: ConfigService,
    private readonly llm: LlmService,
    private readonly alertRunner: AlertsService,
    private readonly settings: SettingsService,
    @InjectModel(CandleRecord.name) private readonly candles: Model<CandleRecord>,
    @InjectModel(TradeJournalEntry.name) private readonly journal: Model<TradeJournalEntry>,
    @InjectModel(AlertEvent.name) private readonly alerts: Model<AlertEvent>,
  ) {}

  @Get('status')
  async overview(@Req() request: AuthenticatedRequest) {
    const ownerId = request.user.id;
    const alertSettings = await this.settings.getOrCreate(ownerId);
    const symbols = defaultSymbols(this.config);
    const candleCount = await this.candles.estimatedDocumentCount();
    const journalCount = await this.journal.countDocuments({ ownerId });
    const alertCount = await this.alerts.countDocuments({ ownerId });
    const latestCandle = await this.candles.findOne().sort({ time: -1 }).select('time').lean();
    const mrpcKey =
      Boolean(this.config.get('META_RPC_API_KEY')) || Boolean(this.config.get('MRPC_API_KEY'));

    return {
      summary_mr:
        'Fusion AI Agent: MRPC candles, sentiment fusion, alerts (web/mobile push + optional Telegram), call journal Study.',
      flows: {
        alerts: 'Scan → Technical + News + Social → journal match → BUY/SELL → push + UI.',
        journal: 'CSV/Excel → Study (Gemini) → learned strategies.',
        settings: 'Timeframes, weights, push/Telegram toggles.',
      },
      checks: {
        mrpc: mrpcKey,
        gemini: this.llm.enabled,
        telegram: Boolean(this.config.get('TELEGRAM_BOT_TOKEN') && this.config.get('TELEGRAM_CHAT_ID')),
        candles_in_db: candleCount,
        last_candle_at: latestCandle?.time ?? null,
        journal_calls: journalCount,
        alerts_saved: alertCount,
      },
      symbols,
      timeframes: defaultTimeframes(this.config),
      alert_timeframes: alertSettings.defaultAlertTimeframes?.length
        ? alertSettings.defaultAlertTimeframes
        : defaultAlertTimeframes(this.config),
      auto_scan: this.alertRunner.getAutoScanStatus(),
      market_bias: this.alertRunner.getLastMarketBias(ownerId),
      hint_mr:
        candleCount === 0
          ? 'Settings → MRPC verify करा. नंतर Journal → Study.'
          : 'Journal मध्ये call import करा, Study दाबा. Alerts tab मध्ये fusion signals पहा.',
    };
  }
}