import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { StrategyAccessService } from '../access/strategy-access.service';
import { AutoTradeSession } from '../auto-trade/auto-trade.schema';
import type { TelegramWatchEntry } from '../auto-trade/telegram-watch.types';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { timeframeToMinutes } from '../candlestick-strategies/candlestick-strategy.types';
import { pipRuleKey } from '../candlestick-strategies/core/pip-calculation.util';
import { CandlestickStrategyConfigRecord } from '../candlestick-strategies/schemas/candlestick-strategy-config.schema';
import { AlertSender } from '../india/alerts/alert-sender.service';
import { ForexAlertAccess } from './forex-alert-access.service';
import { forexSampleAlerts, forexSampleFreeAlerts, forexText } from './forex-alert-messages';
import { forexHigh } from './forex-alert-rules';
import { findForexAlertStrategy, FOREX_SYMBOLS, forexAlertStrategies } from './forex-alert-strategies';
import { ForexAlertChannel, ForexAlertSetting, ForexAlertSignal } from './forex-alert.schemas';
import { ForexMarketService } from './forex-market.service';
import { CreateForexAlertDto, TestForexAlertDto, UpdateForexAlertDto, UpdateForexChannelDto } from './forex-alerts.dto';

/** The Forex Strategies page: which strategy, symbol and timeframe send Telegram alerts, and where to. */
@Injectable()
export class ForexAlertsService implements OnModuleInit {
  private readonly logger = new Logger(ForexAlertsService.name);

  constructor(
    @InjectModel(ForexAlertChannel.name) private readonly channels: Model<ForexAlertChannel>,
    @InjectModel(ForexAlertSetting.name) private readonly settings: Model<ForexAlertSetting>,
    @InjectModel(ForexAlertSignal.name) private readonly signals: Model<ForexAlertSignal>,
    @InjectModel(CandlestickStrategyConfigRecord.name) private readonly candlestickConfigs: Model<CandlestickStrategyConfigRecord>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    @InjectModel(AutoTradeSession.name) private readonly autoTradeSessions: Model<AutoTradeSession>,
    private readonly access: ForexAlertAccess,
    private readonly sender: AlertSender,
    private readonly market: ForexMarketService,
    private readonly config: ConfigService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  async onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    await this.migrateCandlestick().catch((error) => this.logger.warn(`Candlestick move failed: ${String(error)}`));
    await this.migrateAutoTradeTelegram().catch((error) => this.logger.warn(`Auto trade alerts move failed: ${String(error)}`));
  }

  /**
   * Auto trade's own Telegram alerts (the trade strategy and its add-ons) become forex alert rows, once, and are
   * switched off there; auto trade keeps trading on MT5. A strategy or symbol that Forex Strategies has no alert
   * for is only switched off. Returns the rows made.
   */
  async migrateAutoTradeTelegram(): Promise<number> {
    const sessions = await this.autoTradeSessions.find({
      forexAlertsMigrated: { $ne: true },
      $or: [{ telegramAlertsEnabled: true }, { 'telegramWatchStrategies.0': { $exists: true } }],
    }).lean().exec();
    const fallbackChat = (this.config.get<string>('TELEGRAM_CHAT_ID') ?? '').trim();
    let made = 0;
    for (const session of sessions) {
      const symbol = pipRuleKey(session.symbol ?? 'XAUUSD');
      const lanes: Array<{ strategyId: string; timeframe?: number }> = [];
      if (session.telegramAlertsEnabled) lanes.push({ strategyId: session.strategyId, timeframe: session.timeframe });
      for (const watch of (session.telegramWatchStrategies ?? []) as TelegramWatchEntry[]) {
        if (watch.alertsEnabled !== false) lanes.push({ strategyId: watch.strategyId, timeframe: watch.timeframe });
      }
      for (const lane of lanes) {
        const strategy = findForexAlertStrategy(lane.strategyId);
        if (!strategy || !strategy.symbols.includes(symbol)) {
          this.logger.warn(`Auto trade alert ${lane.strategyId} on ${symbol} has no forex alert; switched off only.`);
          continue;
        }
        const timeframe = lane.timeframe && strategy.timeframes.includes(lane.timeframe) ? lane.timeframe : strategy.timeframes[0];
        const result = await this.settings.updateOne(
          { ownerId: String(session.ownerId), strategyId: strategy.id, symbol, timeframe },
          {
            $setOnInsert: {
              enabled: true, sendFree: true, telegramChatId: session.telegramChatId?.trim() || fallbackChat,
              mt5AutoTrade: false, accountId: '', lots: 0.01, lastBarTime: 0, lastError: '',
            },
          },
          { upsert: true },
        ).exec();
        made += result.upsertedCount;
      }
      const watches = ((session.telegramWatchStrategies ?? []) as TelegramWatchEntry[]).map((watch) => ({ ...watch, alertsEnabled: false }));
      await this.autoTradeSessions.updateOne(
        { _id: session._id },
        { $set: { telegramAlertsEnabled: false, telegramWatchStrategies: watches, forexAlertsMigrated: true } },
      ).exec();
    }
    if (made) this.logger.log(`Moved ${made} auto trade Telegram alert(s) to Forex Strategies.`);
    return made;
  }

  /**
   * The old candlestick alerts that were on become forex alert rows (same group and MT5 settings) and are switched
   * off there, once, so nobody loses alerts and nothing is sent twice.
   */
  async migrateCandlestick(): Promise<number> {
    const old = await this.candlestickConfigs.find({ enabled: true, forexAlertsMigrated: { $ne: true } }).lean().exec();
    const fallbackChat = (this.config.get<string>('TELEGRAM_CHAT_ID') ?? '').trim();
    let moved = 0;
    for (const row of old) {
      const key = pipRuleKey(row.symbol ?? 'XAUUSD');
      const symbol = (FOREX_SYMBOLS as readonly string[]).includes(key) ? key : (row.symbol ?? 'XAUUSD').toUpperCase();
      await this.settings.updateOne(
        { ownerId: String(row.ownerId), strategyId: row.strategyId, symbol, timeframe: timeframeToMinutes(row.timeframe) },
        {
          $setOnInsert: {
            enabled: true, sendFree: true, telegramChatId: row.telegramChatId?.trim() || fallbackChat,
            mt5AutoTrade: Boolean(row.mt5AutoTradeEnabled), accountId: row.accountId ?? '', lots: row.mt5Volume ?? 0.01,
            lastBarTime: 0, lastError: '',
          },
        },
        { upsert: true },
      ).exec();
      await this.candlestickConfigs.updateOne({ _id: row._id }, { $set: { enabled: false, forexAlertsMigrated: true } }).exec();
      moved += 1;
    }
    if (moved) this.logger.log(`Moved ${moved} candlestick alert(s) to Forex Strategies.`);
    return moved;
  }

  async overview(ownerId: string) {
    const [planAllowed, channel, rows, recent, closed, feedSource, mt5Accounts, open] = await Promise.all([
      this.access.check(ownerId),
      this.channels.findOne({ ownerId }).lean().exec(),
      this.settings.find({ ownerId }).sort({ createdAt: 1 }).lean().exec(),
      this.signals.find({ ownerId }).sort({ createdAt: -1 }).limit(50).lean().exec(),
      this.signals.find({ ownerId, status: 'CLOSED' }).select('settingId pips').lean().exec(),
      this.market.source().catch(() => 'OFF' as const),
      isValidObjectId(ownerId)
        ? this.accounts.find({ ownerId: new Types.ObjectId(ownerId), platform: 'MT5' }).select('displayName brokerName accountLogin').lean().exec()
        : Promise.resolve([]),
      this.rules?.of(ownerId),
    ]);
    const stats = new Map<string, { closed: number; wins: number; pips: number }>();
    for (const signal of closed) {
      const row = stats.get(signal.settingId) ?? { closed: 0, wins: 0, pips: 0 };
      row.closed += 1;
      if ((signal.pips ?? 0) > 0) row.wins += 1;
      row.pips = Math.round((row.pips + (signal.pips ?? 0)) * 10) / 10;
      stats.set(signal.settingId, row);
    }
    const shown = (id: string) => open?.allows('FOREX', id) ?? true;
    const nameOf = (id: string) => findForexAlertStrategy(id)?.name ?? id;
    return {
      planAllowed: planAllowed !== false,
      feedConnected: feedSource === 'MT5',
      feedSource,
      telegramConfigured: this.sender.configured(),
      channel: {
        telegramChatId: channel?.telegramChatId ?? '', freeChatId: channel?.freeChatId ?? '', premiumLink: channel?.premiumLink ?? '',
        reportDay: channel?.reportDay ?? '', reportError: channel?.reportError ?? '',
      },
      options: { strategies: forexAlertStrategies().filter(({ id }) => shown(id)), symbols: [...FOREX_SYMBOLS] },
      accounts: mt5Accounts.map((row) => ({
        id: String(row._id), label: row.displayName || `${row.brokerName ?? 'MT5'} ${row.accountLogin ?? ''}`.trim(),
      })),
      settings: rows.filter((row) => shown(row.strategyId)).map((row) => ({
        id: String(row._id), strategyId: row.strategyId, strategyName: nameOf(row.strategyId), symbol: row.symbol, timeframe: row.timeframe,
        enabled: row.enabled, sendFree: row.sendFree !== false, telegramChatId: row.telegramChatId ?? '',
        mt5AutoTrade: Boolean(row.mt5AutoTrade), accountId: row.accountId ?? '', lots: row.lots ?? 0.01, slTrail: Boolean(row.slTrail), lastError: row.lastError ?? '',
        stats: stats.get(String(row._id)) ?? { closed: 0, wins: 0, pips: 0 },
      })),
      signals: recent.map((signal) => ({
        id: String(signal._id), settingId: signal.settingId, strategyId: signal.strategyId, strategyName: nameOf(signal.strategyId),
        symbol: signal.symbol, timeframe: signal.timeframe, side: signal.side, status: signal.status, entryType: signal.entryType,
        entry: signal.entry, stop: signal.stop, target1: signal.target1, target: signal.target, target1Done: signal.target1Done,
        exitPrice: signal.exitPrice, exitReason: signal.exitReason, pips: signal.pips, mt5Error: signal.mt5Error,
        ...(() => { const { high, highPips } = forexHigh(signal); return { priceHigh: high, highPips }; })(),
        createdAt: (signal as unknown as { createdAt?: Date }).createdAt, entryAt: signal.entryAt, exitAt: signal.exitAt,
      })),
    };
  }

  /** Only the fields sent change. */
  async setChannel(ownerId: string, body: UpdateForexChannelDto) {
    await this.rules?.assertTelegram(ownerId);
    const set: Partial<ForexAlertChannel> = {};
    if (body.telegramChatId !== undefined) set.telegramChatId = body.telegramChatId.trim();
    if (body.freeChatId !== undefined) set.freeChatId = body.freeChatId.trim();
    if (body.premiumLink !== undefined) set.premiumLink = body.premiumLink.trim();
    await this.channels.updateOne({ ownerId }, { $set: set }, { upsert: true }).exec();
    return set;
  }

  async create(ownerId: string, body: CreateForexAlertDto) {
    await this.access.assertAllowed(ownerId);
    await this.rules?.assertStrategy(ownerId, 'FOREX', body.strategyId);
    await this.rules?.assertChat(ownerId, body.telegramChatId);
    const strategy = findForexAlertStrategy(body.strategyId)!;
    if (!strategy.timeframes.includes(body.timeframe)) {
      throw new BadRequestException(`${strategy.name} runs on ${strategy.timeframes.map((tf) => `${tf}m`).join(', ')} candles only.`);
    }
    if (!strategy.symbols.includes(body.symbol)) throw new BadRequestException(`${strategy.name} is for ${strategy.symbols.join(', ')} only.`);
    const mt5AutoTrade = strategy.kind === 'candlestick' && Boolean(body.mt5AutoTrade);
    if (mt5AutoTrade) await this.assertOwnAccount(ownerId, body.accountId);
    try {
      const row = await this.settings.create({
        ownerId, strategyId: body.strategyId, symbol: body.symbol, timeframe: body.timeframe, enabled: true,
        sendFree: body.sendFree ?? true, telegramChatId: body.telegramChatId?.trim() ?? '',
        mt5AutoTrade, accountId: mt5AutoTrade ? body.accountId : '', lots: body.lots ?? 0.01, slTrail: mt5AutoTrade && Boolean(body.slTrail),
        // 0: the engine records the candle that is closed now and starts with the next one.
        lastBarTime: 0,
      });
      return { id: String(row._id) };
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new ConflictException('This strategy already has an alert for this symbol and timeframe.');
      }
      throw error;
    }
  }

  async update(ownerId: string, id: string, body: UpdateForexAlertDto) {
    const row = await this.find(ownerId, id);
    if (body.enabled === true && !row.enabled) {
      await this.access.assertAllowed(ownerId);
      await this.rules?.assertStrategy(ownerId, 'FOREX', row.strategyId);
    }
    await this.rules?.assertChat(ownerId, body.telegramChatId, row.telegramChatId);
    const set: Partial<ForexAlertSetting> = {};
    if (body.enabled !== undefined) set.enabled = body.enabled;
    if (body.sendFree !== undefined) set.sendFree = body.sendFree;
    if (body.telegramChatId !== undefined) set.telegramChatId = body.telegramChatId.trim();
    if (body.lots !== undefined) set.lots = body.lots;
    if (body.slTrail !== undefined) set.slTrail = body.slTrail;
    if (body.accountId !== undefined) set.accountId = body.accountId;
    if (body.mt5AutoTrade !== undefined) {
      if (body.mt5AutoTrade && findForexAlertStrategy(row.strategyId)?.kind !== 'candlestick') {
        throw new BadRequestException('MT5 auto trade for this strategy is on the Auto trade page.');
      }
      set.mt5AutoTrade = body.mt5AutoTrade;
    }
    if (set.mt5AutoTrade ?? row.mt5AutoTrade) await this.assertOwnAccount(ownerId, set.accountId ?? row.accountId);
    // Switched on again: start with the next candle, not with what closed while it was off.
    if (body.enabled === true && !row.enabled) Object.assign(set, { lastBarTime: 0, lastError: '' });
    await this.settings.updateOne({ _id: row._id }, { $set: set }).exec();
    if (body.enabled === false) await this.stopWaiting(String(row._id));
    return { ok: true };
  }

  async remove(ownerId: string, id: string) {
    const row = await this.find(ownerId, id);
    await this.stopWaiting(String(row._id));
    // Deleted: nothing more is sent, so an open signal ends here without an exit message.
    await this.signals.updateMany(
      { settingId: String(row._id), status: 'OPEN' }, { $set: { status: 'CLOSED', exitReason: 'STOPPED', exitAt: new Date() } },
    ).exec();
    await this.settings.deleteOne({ _id: row._id }).exec();
    return { ok: true };
  }

  async test(ownerId: string, body: TestForexAlertDto) {
    await this.rules?.assertTelegram(ownerId);
    if (!this.sender.configured()) throw new BadRequestException('Telegram is not set up on the server yet.');
    const channel = await this.channels.findOne({ ownerId }).lean().exec();
    const chat = body.telegramChatId?.trim() || channel?.telegramChatId || '';
    if (!chat) throw new BadRequestException('Enter a Telegram chat ID first.');
    const strategy = body.strategyId ? findForexAlertStrategy(body.strategyId) : undefined;
    if (!strategy) {
      await this.sendThread(chat, [forexText.test()]);
      return { ok: true, sent: 1 };
    }
    const symbol = body.symbol && strategy.symbols.includes(body.symbol) ? body.symbol : strategy.symbols[0];
    const timeframe = body.timeframe ?? strategy.timeframes[0];
    const side = strategy.side === 'SELL' ? 'SELL' : 'BUY';
    const waits = strategy.kind === 'candlestick';
    // As in a real signal: the card first, then the replies to it. The cancelled sample is a card of its own.
    const paid = forexSampleAlerts(strategy.id, symbol, timeframe, side, waits);
    await this.sendThread(chat, paid.slice(0, -1));
    await this.sendThread(chat, paid.slice(-1));
    let sent = paid.length;
    if (channel?.freeChatId) {
      const free = forexSampleFreeAlerts(strategy.id, symbol, timeframe, side, channel.premiumLink ?? '');
      await this.sendThread(channel.freeChatId, free, 'free group');
      sent += free.length;
    }
    return { ok: true, sent };
  }

  /** A field so tests can make it 0. */
  sampleGapMs = 1100;

  /** The first message, then the others as replies to it; about one a second, as Telegram allows in a group. */
  private async sendThread(chat: string, messages: string[], which = 'chat') {
    let first: number | undefined;
    for (const [index, text] of messages.entries()) {
      await new Promise((resolve) => setTimeout(resolve, this.sampleGapMs));
      const id = await this.sender.post(chat, text, first);
      if (id === null) {
        throw new BadRequestException(`Telegram did not accept the message in the ${which}. Check the chat ID and that the bot was added to it.`);
      }
      if (index === 0) first = id || undefined;
    }
  }

  private async assertOwnAccount(ownerId: string, accountId?: string) {
    const ok = accountId && isValidObjectId(accountId) && isValidObjectId(ownerId)
      && await this.accounts.exists({ _id: accountId, ownerId: new Types.ObjectId(ownerId) });
    if (!ok) throw new BadRequestException('Pick one of your MT5 accounts for auto trade.');
  }

  private async stopWaiting(settingId: string) {
    await this.signals.updateMany(
      { settingId, status: 'WAITING' }, { $set: { status: 'CANCELLED', exitReason: 'STOPPED', exitAt: new Date() } },
    ).exec();
  }

  private async find(ownerId: string, id: string) {
    const row = isValidObjectId(id) ? await this.settings.findOne({ _id: id, ownerId }).exec() : null;
    if (!row) throw new NotFoundException('Alert not found.');
    return row;
  }
}
