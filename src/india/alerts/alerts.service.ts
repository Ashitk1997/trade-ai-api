import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { UpstoxIndex } from '../backtest/upstox-index';
import { Underlying, UNDERLYINGS } from '../broker/broker.types';
import { soldAfterParts } from '../engine/part-exits';
import { INDIA_CONNECTION } from '../india-database.module';
import { findStrategy, STRATEGIES, strategyCode } from '../strategy/strategy.registry';
import { TIMEFRAMES } from '../strategy/strategy.types';
import { AlertAccessService } from './alert-access.service';
import { istClock } from '../market/session';
import { alertHigh, alertText, exitPremium, lotsOf, optionPoints, sampleAlerts, sampleFreeAlerts } from './alert-messages';
import { DEFAULT_LOT_SIZE } from './alert-report';
import { AlertSender } from './alert-sender.service';
import { AlertChannel, AlertSetting, AlertSignal } from './alert.schemas';
import { CreateAlertSettingDto, TestAlertDto, UpdateAlertChannelDto, UpdateAlertSettingDto } from './alerts.dto';

/** The India Index Strategies page: which strategy, index and timeframe send Telegram alerts, and where to. */
@Injectable()
export class AlertsService {
  constructor(
    @InjectModel(AlertChannel.name, INDIA_CONNECTION) private readonly channels: Model<AlertChannel>,
    @InjectModel(AlertSetting.name, INDIA_CONNECTION) private readonly settings: Model<AlertSetting>,
    @InjectModel(AlertSignal.name, INDIA_CONNECTION) private readonly signals: Model<AlertSignal>,
    private readonly access: AlertAccessService,
    private readonly sender: AlertSender,
    private readonly upstox: UpstoxIndex,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  async overview(ownerId: string) {
    const [planAllowed, channel, rows, recent, closed, open] = await Promise.all([
      this.access.check(ownerId),
      this.channels.findOne({ ownerId }).lean().exec(),
      this.settings.find({ ownerId }).sort({ createdAt: 1 }).lean().exec(),
      this.signals.find({ ownerId }).sort({ createdAt: -1 }).limit(50).lean().exec(),
      this.signals.find({ ownerId, status: 'CLOSED' }).select('settingId points').lean().exec(),
      this.rules?.of(ownerId),
    ]);
    const stats = new Map<string, { closed: number; wins: number; points: number }>();
    for (const signal of closed) {
      const row = stats.get(signal.settingId) ?? { closed: 0, wins: 0, points: 0 };
      row.closed += 1;
      if ((signal.points ?? 0) > 0) row.wins += 1;
      row.points = Math.round((row.points + (signal.points ?? 0)) * 100) / 100;
      stats.set(signal.settingId, row);
    }
    const shown = (id: string) => open?.allows('INDIA', id) ?? true;
    return {
      planAllowed: planAllowed !== false,
      upstoxConfigured: this.upstox.configured(),
      telegramConfigured: this.sender.configured(),
      channel: {
        telegramChatId: channel?.telegramChatId ?? '', reportDay: channel?.reportDay ?? '', reportError: channel?.reportError ?? '',
        freeChatId: channel?.freeChatId ?? '', premiumLink: channel?.premiumLink ?? '',
      },
      options: {
        strategies: STRATEGIES.filter(({ id }) => shown(id)).map((strategy) => ({
          id: strategy.id, name: strategy.name, code: strategyCode(strategy.id), side: strategy.side, summary: strategy.summary ?? '',
          timeframes: [...(strategy.timeframes ?? TIMEFRAMES)], defaultSlBuffer: strategy.defaultSlBuffer ?? 0,
          expiryDayOnly: [...(strategy.expiryDayOnly ?? [])], evenLots: Boolean(strategy.evenLots), sellsByLots: Boolean(strategy.partExits) && !strategy.flips,
        })),
        underlyings: [...UNDERLYINGS],
      },
      settings: rows.filter((row) => shown(row.strategyId)).map((row) => ({
        id: String(row._id), strategyId: row.strategyId, strategyName: findStrategy(row.strategyId)?.name ?? row.strategyId,
        underlying: row.underlying, timeframe: row.timeframe, slBufferPoints: row.slBufferPoints, lots: row.lots ?? 1, enabled: row.enabled, sendFree: row.sendFree !== false,
        telegramChatId: row.telegramChatId ?? '', lastError: row.lastError ?? '',
        stats: stats.get(String(row._id)) ?? { closed: 0, wins: 0, points: 0 },
      })),
      signals: recent.map((signal) => ({
        ...premiumView(signal),
        id: String(signal._id), settingId: signal.settingId, strategyId: signal.strategyId,
        strategyName: findStrategy(signal.strategyId)?.name ?? signal.strategyId, underlying: signal.underlying,
        timeframe: signal.timeframe, side: signal.side, status: signal.status, tradingDay: signal.tradingDay,
        spotEntry: signal.spotEntry, spotStop: signal.spotStop, spotTarget1: signal.spotTarget1, spotTarget: signal.spotTarget,
        target1Done: signal.target1Done, partsSold: signal.partMarks?.length, lots: signal.lots,
        lotsSold: signal.partMarks?.length ? soldAfterParts(lotsOf(signal), 1, signal.partMarks.length) : undefined, strike: signal.strike, optionType: signal.optionType, expiry: signal.expiry,
        spotAtEntry: signal.spotAtEntry, spotAtExit: signal.spotAtExit, exitReason: signal.exitReason, points: signal.points,
        createdAt: (signal as unknown as { createdAt?: Date }).createdAt, entryAt: signal.entryAt, exitAt: signal.exitAt,
      })),
    };
  }

  /** Only the fields sent change. */
  async setChannel(ownerId: string, body: UpdateAlertChannelDto) {
    await this.rules?.assertTelegram(ownerId);
    const set: Partial<AlertChannel> = {};
    if (body.telegramChatId !== undefined) set.telegramChatId = body.telegramChatId.trim();
    if (body.freeChatId !== undefined) set.freeChatId = body.freeChatId.trim();
    if (body.premiumLink !== undefined) set.premiumLink = body.premiumLink.trim();
    await this.channels.updateOne({ ownerId }, { $set: set }, { upsert: true }).exec();
    return set;
  }

  async create(ownerId: string, body: CreateAlertSettingDto) {
    await this.access.assertAllowed(ownerId);
    await this.rules?.assertStrategy(ownerId, 'INDIA', body.strategyId);
    await this.rules?.assertChat(ownerId, body.telegramChatId);
    const strategy = findStrategy(body.strategyId)!;
    if (strategy.timeframes && !strategy.timeframes.some((tf) => tf === body.timeframe)) {
      throw new BadRequestException(`${strategy.name} works on ${strategy.timeframes.join(', ')} minute candles only.`);
    }
    const lots = body.lots ?? (strategy.partExits && !strategy.flips ? 3 : strategy.evenLots ? 2 : 1);
    if (strategy.evenLots && lots % 2 !== 0) throw new BadRequestException(`${strategy.name} sells half at TP1, so use 2, 4, 6… lots.`);
    try {
      const row = await this.settings.create({
        ownerId, strategyId: body.strategyId, underlying: body.underlying, timeframe: body.timeframe,
        slBufferPoints: body.slBufferPoints, lots, telegramChatId: body.telegramChatId?.trim() ?? '', enabled: true,
        sendFree: body.sendFree ?? true,
        // The candle that is already closed was not watched: start with the next one.
        lastBarTime: Math.floor(Date.now() / 1000),
      });
      return { id: String(row._id) };
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new ConflictException('This strategy already has an alert for this index and timeframe.');
      }
      throw error;
    }
  }

  async update(ownerId: string, id: string, body: UpdateAlertSettingDto) {
    const row = await this.find(ownerId, id);
    if (body.enabled === true && !row.enabled) {
      await this.access.assertAllowed(ownerId);
      await this.rules?.assertStrategy(ownerId, 'INDIA', row.strategyId);
    }
    await this.rules?.assertChat(ownerId, body.telegramChatId, row.telegramChatId);
    const set: Partial<AlertSetting> = {};
    if (body.enabled !== undefined) set.enabled = body.enabled;
    if (body.slBufferPoints !== undefined) set.slBufferPoints = body.slBufferPoints;
    if (body.sendFree !== undefined) set.sendFree = body.sendFree;
    if (body.lots !== undefined) {
      if (findStrategy(row.strategyId)?.evenLots && body.lots % 2 !== 0) {
        throw new BadRequestException('This strategy sells half at TP1, so use 2, 4, 6… lots.');
      }
      set.lots = body.lots;
    }
    if (body.telegramChatId !== undefined) set.telegramChatId = body.telegramChatId.trim();
    // Switched on again: start with the next candle, not with what closed while it was off.
    if (body.enabled === true && !row.enabled) Object.assign(set, { lastBarTime: Math.floor(Date.now() / 1000), lastError: '' });
    await this.settings.updateOne({ _id: row._id }, { $set: set }).exec();
    if (body.enabled === false) await this.stopWaiting(String(row._id));
    return { ok: true };
  }

  async remove(ownerId: string, id: string) {
    const row = await this.find(ownerId, id);
    await this.stopWaiting(String(row._id));
    // Deleted: nothing more is sent, so an open signal ends here without an exit message.
    await this.signals.updateMany(
      { settingId: String(row._id), status: 'OPEN' },
      { $set: { status: 'CLOSED', exitReason: 'STOPPED', exitAt: new Date() } },
    ).exec();
    await this.settings.deleteOne({ _id: row._id }).exec();
    return { ok: true };
  }

  async test(ownerId: string, body: TestAlertDto) {
    await this.rules?.assertTelegram(ownerId);
    if (!this.sender.configured()) throw new BadRequestException('Telegram is not set up on the server yet.');
    const channel = await this.channels.findOne({ ownerId }).lean().exec();
    const chat = body.telegramChatId?.trim() || channel?.telegramChatId || '';
    if (!chat) throw new BadRequestException('Enter a Telegram chat ID first.');
    const strategy = body.strategyId ? findStrategy(body.strategyId) : undefined;
    if (!strategy) {
      await this.sendThread(chat, [alertText.test()]);
      return { ok: true, sent: 1 };
    }
    const args = [
      strategy.id, (body.underlying ?? UNDERLYINGS[0]) as Underlying, body.timeframe ?? strategy.timeframes?.[0] ?? 5,
      istClock(Date.now() / 1000).day, strategy.side === 'SELL' ? 'SELL' : 'BUY', Boolean(strategy.evenLots),
    ] as const;
    // As in a real signal: the card first, then the replies to it. The cancelled sample is a card of its own.
    const paid = sampleAlerts(...args);
    await this.sendThread(chat, paid.slice(0, -1));
    await this.sendThread(chat, paid.slice(-1));
    let sent = paid.length;
    const freeChat = channel?.freeChatId ?? '';
    if (freeChat) {
      const free = sampleFreeAlerts(...args, channel?.premiumLink ?? '');
      await this.sendThread(freeChat, free, 'free group');
      sent += free.length;
    }
    return { ok: true, sent };
  }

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

  /** A field so tests can make it 0. */
  sampleGapMs = 1100;

  private async stopWaiting(settingId: string) {
    await this.signals.updateMany(
      { settingId, status: 'WAITING' },
      { $set: { status: 'CANCELLED', exitReason: 'STOPPED', exitAt: new Date() } },
    ).exec();
  }

  private async find(ownerId: string, id: string) {
    const row = isValidObjectId(id) ? await this.settings.findOne({ _id: id, ownerId }).exec() : null;
    if (!row) throw new NotFoundException('Alert not found.');
    return row;
  }
}

/** Option prices of an alert for the app: entry, exit, option points, and HIGH with its rupees for 1 lot. */
function premiumView(signal: AlertSignal) {
  const exit = signal.status === 'CLOSED' ? exitPremium(signal) : undefined;
  const { high, highPoints } = alertHigh(signal);
  const lotSize = signal.lotSize ?? DEFAULT_LOT_SIZE[signal.underlying];
  return {
    premiumEntry: signal.premiumEntry === undefined ? undefined : Math.round(signal.premiumEntry),
    premiumExit: exit === undefined ? undefined : Math.round(exit),
    optionPoints: exit === undefined ? undefined : optionPoints(signal, exit),
    premiumHigh: high === undefined ? undefined : Math.round(high),
    highPoints,
    highPnl: highPoints !== undefined && lotSize ? highPoints * lotSize : undefined,
    lotSize,
  };
}
