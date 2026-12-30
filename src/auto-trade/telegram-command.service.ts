import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AutoTradeSession, AutoTradeDocument } from './auto-trade.schema';
import { TelegramAlertService } from './telegram-alert.service';
import { AutoTradeService } from './auto-trade.service';
import { TelegramWatchEntry } from './telegram-watch.types';
import { strategyDisplayId } from './telegram-command.util';
import { istCalendarDate } from '../strategies/strategy-ist-calendar.util';
import { previousIstCalendarDate } from './telegram-daily-report.util';
import { telegramBotCanonicalChatId } from '../telegram-group-signals/telegram-chat-id.util';
import { telegramChatIdsMatch } from '../telegram-group-signals/telegram-entity-resolver';
import { telegramFetch } from '../telegram-group-signals/telegram-http.util';
import { DailyReportService } from '../fusion-agent/alerts/daily-report.service';
import { AlertReportService } from '../india/alerts/alert-report.service';
import { FusionService } from '../india/fusion/fusion.service';

/** One India report per chat per minute: anyone in a group can send the command. */
const INDIA_REPORT_GAP_MS = 60_000;
const REPORT_COMMANDS = new Set(['/report', '/report_today', '/report_yesterday', '/india_report']);

@Injectable()
export class TelegramCommandService {
  private readonly logger = new Logger(TelegramCommandService.name);
  private updateOffset = 0;
  private polling = false;
  private readonly indiaReportAt = new Map<string, number>();
  private readonly aiReportAt = new Map<string, number>();

  constructor(
    private readonly config: ConfigService,
    private readonly telegram: TelegramAlertService,
    private readonly autoTrade: AutoTradeService,
    @InjectModel(AutoTradeSession.name) private readonly sessions: Model<AutoTradeSession>,
    private readonly moduleRef: ModuleRef,
  ) {}

  enabled(): boolean {
    const flag = (this.config.get<string>('TELEGRAM_COMMANDS') ?? 'true').trim().toLowerCase();
    if (flag === '0' || flag === 'false' || flag === 'off') return false;
    return Boolean((this.config.get<string>('TELEGRAM_BOT_TOKEN') ?? '').trim());
  }

  async pollUpdates(): Promise<void> {
    if (!this.enabled() || this.polling) return;
    this.polling = true;
    try {
      const token = (this.config.get<string>('TELEGRAM_BOT_TOKEN') ?? '').trim();
      const url = new URL(`https://api.telegram.org/bot${token}/getUpdates`);
      url.searchParams.set('offset', String(this.updateOffset));
      /** Long-poll (Telegram holds up to ~25s when idle). Client abort must exceed this. */
      url.searchParams.set('timeout', '25');
      // channel_post: a command posted in a channel (alert channels), which Telegram does not send as a message.
      url.searchParams.set('allowed_updates', JSON.stringify(['message', 'channel_post']));
      const response = await telegramFetch(url, {}, 'getUpdates poll', 38_000);
      if (!response) return;
      const payload = (await response.json()) as {
        ok?: boolean;
        result?: Array<{
          update_id: number;
          message?: { message_id: number; chat: { id: number; type: string }; text?: string };
          channel_post?: { message_id: number; chat: { id: number; type: string }; text?: string };
        }>;
      };
      if (!response.ok || !payload.ok || !payload.result?.length) return;
      for (const update of payload.result) {
        this.updateOffset = update.update_id + 1;
        const message = update.message ?? update.channel_post;
        if (!message?.text?.startsWith('/')) continue;
        const chatId = telegramBotCanonicalChatId(
          String(message.chat.id),
          this.telegram.defaultChatId(),
        );
        await this.handleCommand(chatId, message.text.trim());
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const cause = error instanceof Error && 'cause' in error ? String(error.cause) : '';
      this.logger.warn(`Telegram poll error: ${msg}${cause ? ` · ${cause}` : ''}`);
    } finally {
      this.polling = false;
    }
  }

  private async handleCommand(chatId: string, text: string): Promise<void> {
    const [rawCommand, ...args] = text.split(/\s+/);
    const command = rawCommand.split('@')[0].toLowerCase();
    const allowed = await this.chatAllowed(chatId);
    // India alert groups: /report sends the India report (the forex report stays for forex-linked chats).
    if (REPORT_COMMANDS.has(command) && (command === '/india_report' || !allowed)) {
      const handled = await this.sendIndiaReport(chatId, command === '/report_yesterday' ? 'yesterday' : args[0], command === '/india_report');
      if (handled) return;
    }
    if (command === '/ai_report') {
      await this.sendAiReports(chatId, args[0]);
      return;
    }
    if (!allowed && command !== '/help' && command !== '/start') {
      await this.telegram.sendPlainMessage(
        chatId,
        'This chat is not linked to TradeAI Pro. Set TELEGRAM_CHAT_ID in API .env or telegramChatId on your auto-trade session.',
      );
      return;
    }

    switch (command) {
      case '/start':
      case '/help':
        await this.telegram.sendPlainMessage(chatId, this.helpText());
        return;
      case '/ping':
        await this.telegram.sendPlainMessage(
          chatId,
          `Pong · ${new Date().toISOString()} · Telegram alerts ${this.telegram.isConfigured() ? 'configured' : 'missing CHAT_ID or token'}`,
        );
        return;
      case '/status':
        await this.telegram.sendPlainMessage(chatId, await this.statusText(chatId));
        return;
      case '/test':
      case '/test_buy':
        await this.sendTestSignal(chatId, 'BUY', args[0]);
        return;
      case '/test_sell':
        await this.sendTestSignal(chatId, 'SELL', args[0]);
        return;
      case '/test_tp':
        await this.sendTestWithTp(chatId, args[0]);
        return;
      case '/cycle':
        await this.runOneCycle(chatId);
        return;
      case '/report':
      case '/report_today':
        await this.sendReport(chatId, args[0]);
        return;
      case '/report_yesterday':
        await this.sendReport(chatId, 'yesterday');
        return;
      default:
        await this.telegram.sendPlainMessage(chatId, 'Unknown command. Send /help for testing commands.');
    }
  }

  private helpText(): string {
    return [
      'TradeAI Pro — Telegram test commands',
      '',
      '/ping — bot + API reachability',
      '/status — auto-trade sessions for this chat',
      '/test_buy [symbol] — sample BUY alert (default XAUUSD)',
      '/test_sell [symbol] — sample SELL alert',
      '/test_tp [symbol] — sample alert + TP1 reply thread',
      '/cycle — run one engine cycle now (all sessions for this chat)',
      '/report — today’s Telegram alert report (IST, image + caption)',
      '/report_yesterday — same report for yesterday',
      '/report 2026-03-08 — optional date (YYYY-MM-DD)',
      '/india_report [yesterday|YYYY-MM-DD] — India index options report (in an India alerts group, /report works too)',
      '/ai_report [yesterday|YYYY-MM-DD] — this group’s own report: India alerts, India Fusion AI or Fusion AI Agent',
      '',
      'Live alerts still come from the auto-trade engine (~45s). These are for testing only.',
    ].join('\n');
  }

  private async chatAllowed(chatId: string): Promise<boolean> {
    const def = this.telegram.defaultChatId();
    if (def && telegramChatIdsMatch(chatId, def)) return true;
    const rows = await this.sessions.find({ telegramChatId: { $exists: true, $nin: [null, ''] } })
      .select({ telegramChatId: 1 })
      .limit(50)
      .lean()
      .exec();
    return rows.some((row) => telegramChatIdsMatch(chatId, String(row.telegramChatId ?? '')));
  }

  private async sessionsForChat(chatId: string): Promise<AutoTradeDocument[]> {
    const def = this.telegram.defaultChatId();
    if (def && telegramChatIdsMatch(chatId, def)) {
      return this.sessions.find({}).limit(10).exec();
    }
    const rows = await this.sessions.find({ telegramChatId: { $exists: true, $nin: [null, ''] } })
      .limit(50)
      .exec();
    return rows.filter((row) => telegramChatIdsMatch(chatId, String(row.telegramChatId ?? ''))).slice(0, 10);
  }

  private async statusText(chatId: string): Promise<string> {
    const rows = await this.sessionsForChat(chatId);
    if (rows.length === 0) {
      return 'No auto-trade sessions found for this chat.';
    }
    const lines: string[] = ['Auto-trade status:'];
    for (const row of rows) {
      const watches = (row.telegramWatchStrategies ?? []) as TelegramWatchEntry[];
      const watchNames = watches.map((w) => strategyDisplayId(w.strategyId)).join(', ') || '—';
      const mode = row.enabled && row.telegramAlertsEnabled
        ? 'MT5 + Telegram'
        : row.enabled
          ? 'MT5 only'
          : row.telegramAlertsEnabled
            ? 'Telegram only'
            : 'Off';
      lines.push(
        `· ${strategyDisplayId(row.strategyId)} · ${row.symbol} · ${mode}`,
        `  Add-ons: ${watchNames}`,
        `  Last signal: ${row.lastSignal ?? '—'} · runs ${row.lastRunAt ? row.lastRunAt.toISOString() : 'never'}`,
      );
    }
    return lines.join('\n');
  }

  private async sendTestSignal(chatId: string, side: 'BUY' | 'SELL', symbolArg?: string): Promise<void> {
    if (!this.telegram.hasBotToken()) {
      await this.telegram.sendPlainMessage(chatId, 'Set TELEGRAM_BOT_TOKEN in API .env first.');
      return;
    }
    const symbol = (symbolArg ?? 'XAUUSD').toUpperCase().slice(0, 32);
    const entry = side === 'BUY' ? 2650.5 : 2648.2;
    const sl = side === 'BUY' ? entry - 10 : entry + 10;
    const tp1 = side === 'BUY' ? entry + 10 : entry - 10;
    const tp2 = side === 'BUY' ? entry + 20 : entry - 20;
    const tp3 = side === 'BUY' ? entry + 30 : entry - 30;
    const sent = await this.telegram.notifySignal({
      chatId,
      strategyId: 'GOLD_SCALP',
      symbol,
      evaluation: {
        signal: side,
        entryPrice: entry,
        stopLoss: sl,
        takeProfit1: tp1,
        takeProfit2: tp2,
        takeProfit3: tp3,
        alertKey: `TEST:${side}:${Date.now()}`,
      },
    });
    if (!sent) {
      await this.telegram.sendPlainMessage(chatId, 'Test alert failed to send. Check bot token and chat ID.');
      return;
    }
    await this.telegram.sendPlainMessage(chatId, `Test ${side} alert sent (message ${sent.messageId}).`);
  }

  private async sendTestWithTp(chatId: string, symbolArg?: string): Promise<void> {
    if (!this.telegram.hasBotToken()) {
      await this.telegram.sendPlainMessage(chatId, 'Set TELEGRAM_BOT_TOKEN in API .env first.');
      return;
    }
    const symbol = (symbolArg ?? 'XAUUSD').toUpperCase().slice(0, 32);
    const entry = 2650;
    const sent = await this.telegram.notifySignal({
      chatId,
      strategyId: 'EMA_200_CROSS',
      symbol,
      evaluation: {
        signal: 'BUY',
        entryPrice: entry,
        stopLoss: entry - 10,
        takeProfit1: entry + 10,
        takeProfit2: entry + 20,
        takeProfit3: entry + 30,
        alertKey: `TEST:TP:${Date.now()}`,
        note: 'Thread test — next message is TP1 hit reply.',
      },
    });
    if (!sent) {
      await this.telegram.sendPlainMessage(chatId, 'Could not send parent alert.');
      return;
    }
    await this.telegram.notifyTargetHit(chatId, sent.thread, 'TP1', entry + 10);
    await this.telegram.sendPlainMessage(chatId, 'Sent parent alert + TP1 reply (check threaded message).');
  }

  private resolveReportDay(arg?: string): string | undefined {
    const raw = (arg ?? '').trim().toLowerCase();
    if (!raw || raw === 'today') {
      return istCalendarDate(Math.floor(Date.now() / 1000));
    }
    if (raw === 'yesterday') return previousIstCalendarDate();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    return undefined;
  }

  private async sendReport(chatId: string, dayArg?: string): Promise<void> {
    const dayKey = this.resolveReportDay(dayArg);
    if (!dayKey) {
      await this.telegram.sendPlainMessage(
        chatId,
        'Use /report, /report_yesterday, or /report 2026-03-08 (YYYY-MM-DD, IST day).',
      );
      return;
    }
    const result = await this.autoTrade.sendTelegramDailyReportToChat(chatId, dayKey);
    await this.telegram.sendPlainMessage(chatId, result.message);
  }

  /**
   * India alerts daily report in this group. False when the chat has no India alerts and `always` is off, so the caller
   * goes on with the forex commands.
   */
  private async sendIndiaReport(chatId: string, dayArg: string | undefined, always: boolean): Promise<boolean> {
    let reports: AlertReportService;
    try {
      reports = this.moduleRef.get(AlertReportService, { strict: false });
    } catch {
      if (always) await this.telegram.sendPlainMessage(chatId, 'India alerts are not available on this server.');
      return always;
    }
    const owner = await reports.ownerOfChat(chatId);
    if (!owner) {
      if (always) await this.telegram.sendPlainMessage(chatId, 'This group gets no India alerts, so there is no India report for it.');
      return always;
    }
    const day = this.resolveReportDay(dayArg);
    if (!day) {
      await this.telegram.sendPlainMessage(chatId, 'Use /report, /report_yesterday or /report 2026-12-21 (YYYY-MM-DD, IST day).');
      return true;
    }
    const last = this.indiaReportAt.get(chatId) ?? 0;
    if (Date.now() - last < INDIA_REPORT_GAP_MS) return true;
    this.indiaReportAt.set(chatId, Date.now());
    const result = await reports.sendToChat(chatId, day);
    if (result === 'EMPTY') await this.telegram.sendPlainMessage(chatId, `No India alert on ${day}.`);
    if (result === 'FAILED') await this.telegram.sendPlainMessage(chatId, 'The India report could not be sent. Try again in a minute.');
    return true;
  }

  /** One command for the India alerts, India Fusion AI and Fusion AI Agent reports: only what this group gets alerts of. */
  private async sendAiReports(chatId: string, dayArg?: string): Promise<void> {
    const day = this.resolveReportDay(dayArg);
    if (!day) {
      await this.telegram.sendPlainMessage(chatId, 'Use /ai_report, /ai_report yesterday or /ai_report 2026-12-21 (YYYY-MM-DD, IST day).');
      return;
    }
    if (Date.now() - (this.aiReportAt.get(chatId) ?? 0) < INDIA_REPORT_GAP_MS) return;
    this.aiReportAt.set(chatId, Date.now());
    const parts: Array<[name: string, send: () => Promise<string>]> = [
      ['India alerts', () => this.moduleRef.get(AlertReportService, { strict: false }).sendToChat(chatId, day)],
      ['India Fusion AI', () => this.moduleRef.get(FusionService, { strict: false }).sendReportToChat(chatId, day)],
      ['Fusion AI Agent', () => this.moduleRef.get(DailyReportService, { strict: false }).sendToChat(chatId, day)],
    ];
    const notes: string[] = [];
    let sent = 0;
    for (const [name, send] of parts) {
      const result = await send().catch((error: unknown) => {
        this.logger.warn(`/ai_report ${name}: ${error instanceof Error ? error.message : String(error)}`);
        return 'FAILED';
      });
      if (result === 'SENT') sent += 1;
      else if (result === 'EMPTY') notes.push(`${name}: nothing on ${day}.`);
      else if (result === 'OPEN') notes.push(`${name}: the trades of ${day} are still open.`);
      else if (result === 'FAILED') notes.push(`${name}: the report could not be sent. Try again in a minute.`);
    }
    if (notes.length || !sent) await this.telegram.sendPlainMessage(chatId, notes.join('\n') || 'This group gets no India or Fusion AI alerts, so there is no report for it.');
  }

  private async runOneCycle(chatId: string): Promise<void> {
    const rows = await this.sessionsForChat(chatId);
    if (rows.length === 0) {
      await this.telegram.sendPlainMessage(chatId, 'No sessions to run for this chat.');
      return;
    }
    for (const row of rows) {
      await this.autoTrade.runSession(String(row.id));
    }
    await this.telegram.sendPlainMessage(chatId, `Triggered ${rows.length} session cycle(s). Watch for alerts in a few seconds.`);
  }
}
