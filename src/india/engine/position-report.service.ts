import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { AutoTradeSession } from '../../auto-trade/auto-trade.schema';
import { telegramBotCanonicalChatId } from '../../telegram-group-signals/telegram-chat-id.util';
import { AlertChannel, AlertSetting } from '../alerts/alert.schemas';
import { AlertSender } from '../alerts/alert-sender.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { PositionExportDto, PositionHistoryDto, PositionTelegramDto } from './dto';
import { positionReportPdf, positionReportPng, positionsCsv, reportCaption, reportFilename } from './position-report';
import { TradingService } from './trading.service';

export type ReportChat = { id: string; label: string };

/**
 * Closed positions report: a PDF or CSV to download, or the summary picture and the PDF sent to Telegram. Only to a
 * chat the user already set up (India alerts or MT5 auto trade), so nobody can make the bot post in someone else's group.
 */
@Injectable()
export class PositionReportService {
  constructor(
    private readonly trading: TradingService,
    private readonly sender: AlertSender,
    @InjectModel(AlertChannel.name, INDIA_CONNECTION) private readonly channels: Model<AlertChannel>,
    @InjectModel(AlertSetting.name, INDIA_CONNECTION) private readonly settings: Model<AlertSetting>,
    @InjectModel(AutoTradeSession.name) private readonly sessions: Model<AutoTradeSession>,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  /** The file as base64 in JSON, so the web and the app download it the same way they call the API. */
  async export(ownerId: string, query: PositionExportDto): Promise<{ filename: string; mimeType: string; data: string; trades: number }> {
    const report = await this.trading.positionReport(ownerId, historyQuery(query));
    if (query.format === 'csv') {
      return { filename: reportFilename(report, 'csv'), mimeType: 'text/csv', data: Buffer.from(positionsCsv(report), 'utf8').toString('base64'), trades: report.rows.length };
    }
    const pdf = await positionReportPdf(report);
    return { filename: reportFilename(report, 'pdf'), mimeType: 'application/pdf', data: pdf.toString('base64'), trades: report.rows.length };
  }

  async chats(ownerId: string): Promise<{ configured: boolean; chats: ReportChat[] }> {
    if (this.rules && !(await this.rules.telegram(ownerId))) return { configured: false, chats: [] };
    const [channel, settings, sessions] = await Promise.all([
      this.channels.findOne({ ownerId }).lean().exec(),
      this.settings.find({ ownerId, telegramChatId: { $nin: [null, ''] } }, { telegramChatId: 1 }).lean().exec(),
      isValidObjectId(ownerId)
        ? this.sessions.find({ ownerId, telegramChatId: { $nin: [null, ''] } }, { telegramChatId: 1 }).lean().exec()
        : Promise.resolve([]),
    ]);
    const found = new Map<string, ReportChat>();
    const add = (raw: string | undefined, label: string) => {
      const id = telegramBotCanonicalChatId((raw ?? '').trim());
      if (id && !found.has(id)) found.set(id, { id, label: `${label} · ${id}` });
    };
    add(channel?.telegramChatId, 'India alerts chat');
    settings.forEach((row) => add(row.telegramChatId, 'India strategy chat'));
    sessions.forEach((row) => add(row.telegramChatId, 'Auto trade chat'));
    return { configured: this.sender.configured(), chats: [...found.values()] };
  }

  async sendToTelegram(ownerId: string, body: PositionTelegramDto): Promise<{ ok: true; chatId: string; trades: number }> {
    await this.rules?.assertTelegram(ownerId);
    if (!this.sender.configured()) throw new ServiceUnavailableException('Telegram is not set up on this server.');
    const target = telegramBotCanonicalChatId(body.chatId.trim());
    const { chats } = await this.chats(ownerId);
    if (!target || !chats.some((chat) => chat.id === target)) {
      throw new BadRequestException('Pick one of your own Telegram chats (set on India alerts or auto trade).');
    }
    const report = await this.trading.positionReport(ownerId, historyQuery(body));
    const [png, pdf] = await Promise.all([positionReportPng(report), positionReportPdf(report)]);
    const caption = reportCaption(report);
    if (!(await this.sender.sendPhoto(target, png, caption, reportFilename(report, 'png')))) {
      throw new ServiceUnavailableException('Telegram did not take the report. Check that the bot is in that chat and can post.');
    }
    if (!(await this.sender.sendDocument(target, pdf, reportFilename(report, 'pdf'), 'application/pdf'))) {
      throw new ServiceUnavailableException('The summary was sent, but Telegram did not take the PDF.');
    }
    return { ok: true, chatId: target, trades: report.rows.length };
  }
}

/** Only the history filters (no page, format or chat). */
function historyQuery(query: PositionHistoryDto): PositionHistoryDto {
  const { from, to, mode, underlying, strategyId, result } = query;
  return { from, to, mode, underlying, strategyId, result };
}
