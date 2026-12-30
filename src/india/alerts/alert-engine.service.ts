import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { STRATEGY_OFF } from '../../access/strategy-access.util';
import { UpstoxIndex } from '../backtest/upstox-index';
import { BrokerRegistry } from '../broker/broker.registry';
import { OptionContract, Underlying } from '../broker/broker.types';
import { upstoxOptionKey } from '../broker/upstox-priced';
import { decideExit, decideWaiting, firstTargetReached } from '../engine/rules';
import { averageExit, readPartExits } from '../engine/part-exits';
import { INDIA_CONNECTION } from '../india-database.module';
import { isEntryAllowed, isSessionOpen, istClock, lastClosedBarStart } from '../market/session';
import { findStrategy } from '../strategy/strategy.registry';
import { Bar, Timeframe } from '../strategy/strategy.types';
import { AlertAccessService } from './alert-access.service';
import { alertText, FREE_STEP, freeText, lotsOf } from './alert-messages';
import { premiumPlan, setupPremiumPlan } from './alert-premium';
import { AlertSender } from './alert-sender.service';
import {
  AlertChannel, AlertSetting, AlertSettingDocument, AlertSignal, AlertSignalDocument,
} from './alert.schemas';

/** Seconds after a candle closes before asking for it. */
const CANDLE_DELAY = 2;
const PLAN_CHECK_MS = 60_000;

/**
 * Telegram alerts of India index strategies. Runs in the India worker next to the paper-trade engine and uses its
 * strategies and rules, so an alert, a paper trade and a backtest see the same setup. Candles and prices come from
 * the server's Upstox token, so no broker login is needed. It never places an order.
 */
@Injectable()
export class AlertEngineService {
  private readonly logger = new Logger(AlertEngineService.name);
  private running = false;
  private readonly candleRetryAt = new Map<string, number>();

  constructor(
    @InjectModel(AlertChannel.name, INDIA_CONNECTION) private readonly channels: Model<AlertChannel>,
    @InjectModel(AlertSetting.name, INDIA_CONNECTION) private readonly settings: Model<AlertSetting>,
    @InjectModel(AlertSignal.name, INDIA_CONNECTION) private readonly signals: Model<AlertSignal>,
    private readonly upstox: UpstoxIndex,
    private readonly brokers: BrokerRegistry,
    private readonly access: AlertAccessService,
    private readonly sender: AlertSender,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  async prepare(): Promise<void> {
    await Promise.all([this.channels.init(), this.settings.init(), this.signals.init()]);
  }

  /** `now` is epoch seconds (a parameter so tests can set the clock). A pass still running is not started again. */
  async tick(now = Date.now() / 1000): Promise<void> {
    if (this.running || !isSessionOpen(now) || !this.upstox.configured()) return;
    this.running = true;
    try {
      await this.follow(now);
      if (isEntryAllowed(now)) await this.scan(now);
    } finally {
      this.running = false;
    }
  }

  /** Waiting setups and open signals, priced with one quote call. */
  private async follow(now: number): Promise<void> {
    const active = await this.signals.find({ status: { $in: ['WAITING', 'OPEN'] } }).exec();
    if (!active.length) return;
    await this.readParts(active, now);
    const keyOf = (signal: AlertSignal) => this.upstox.indexKey(signal.underlying as Underlying);
    // Open options are priced in the same call: their high for the report, and the free group's steps.
    const optionKeys = active.filter((signal) => signal.status === 'OPEN' && signal.optionKey).map((signal) => signal.optionKey!);
    let prices: Map<string, number>;
    try {
      prices = await this.upstox.prices([...new Set([...active.map(keyOf), ...optionKeys])]);
    } catch (error) {
      this.logger.warn(`No index prices for alerts: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    for (const signal of active) {
      const spot = prices.get(keyOf(signal));
      if (signal.status === 'WAITING') await this.followWaiting(signal, spot, now);
      else await this.followOpen(signal, spot, now, signal.optionKey ? prices.get(signal.optionKey) : undefined);
    }
  }

  /** Signals of strategies with their own exits: as EngineService.readParts, with a message instead of a sale. */
  private async readParts(active: AlertSignalDocument[], now: number): Promise<void> {
    for (const signal of active) {
      const strategy = findStrategy(signal.strategyId);
      if (signal.status !== 'OPEN' || !strategy?.partExits || signal.partExit) continue;
      const due = lastClosedBarStart(now - CANDLE_DELAY, signal.timeframe);
      if (due === null || due <= (signal.partsReadTo ?? signal.barTime)) continue;
      const key = `parts:${signal.underlying}:${signal.timeframe}`;
      if (now < (this.candleRetryAt.get(key) ?? 0)) continue;
      try {
        const candles = await this.upstox.liveCandles(
          signal.underlying as Underlying, signal.timeframe as Timeframe, now, strategy.lookbackDays,
        );
        const state = readPartExits(strategy, signal, candles, due);
        if (!state) {
          this.candleRetryAt.set(key, now + 5);
          continue;
        }
        await this.signals.updateOne({ _id: signal._id, status: 'OPEN' }, { $set: state }).exec();
        signal.set(state);
      } catch (error) {
        this.candleRetryAt.set(key, now + 30);
        this.logger.warn(`No candles for the exits of ${signal.underlying}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private async followWaiting(signal: AlertSignalDocument, spot: number | undefined, now: number) {
    const waiting = { _id: signal._id, status: 'WAITING' as const };
    if (this.rules && !(await this.rules.allows(signal.ownerId, 'INDIA', signal.strategyId))) {
      // Switched off by the owner: a setup that has not entered yet ends without a message.
      await this.signals.updateOne(waiting, { $set: { status: 'CANCELLED', exitReason: 'STOPPED', exitAt: new Date(now * 1000) } }).exec();
      return;
    }
    const decision = decideWaiting(signal, spot, now);
    if (decision === 'WAIT') return;
    if (decision !== 'ENTER') {
      const done = await this.signals.findOneAndUpdate(
        waiting, { $set: { status: 'CANCELLED', exitReason: decision, exitAt: new Date(now * 1000) } }, { returnDocument: 'after' },
      ).exec();
      if (done) await this.notify(done, alertText.cancelled(done));
      return;
    }
    const option = await this.atm(signal.underlying, spot!, signal.side, istClock(now).day);
    const premiums = option ? await this.premiums(signal, option, spot!, now) : {};
    const freeChatId = premiums.premiumEntry === undefined ? '' : await this.freeChat(signal);
    const done = await this.signals.findOneAndUpdate(waiting, {
      $set: {
        status: 'OPEN', spotAtEntry: spot, entryAt: new Date(now * 1000),
        ...(option ? {
          strike: option.strike, optionType: option.optionType, expiry: option.expiry, optionKey: upstoxOptionKey(option),
          lotSize: option.lotSize,
        } : {}),
        ...premiums,
        ...(premiums.premiumEntry === undefined ? {} : { premiumHigh: premiums.premiumEntry }),
        ...(freeChatId ? { freeChatId } : {}),
      },
    }, { returnDocument: 'after' }).exec();
    if (done) await this.notify(done, alertText.entry(done));
  }

  private async followOpen(signal: AlertSignalDocument, spot: number | undefined, now: number, optionLtp?: number) {
    const open = { _id: signal._id, status: 'OPEN' as const };
    if (optionLtp !== undefined) await this.trackHigh(signal, optionLtp);
    const reason = decideExit(signal, spot, now);
    if (!reason) {
      if (optionLtp !== undefined && followsFree(signal)) await this.followFree(signal, optionLtp);
      const marked = signal.partMarks?.length ?? 0;
      if (spot !== undefined && (signal.partsDue?.length ?? 0) > marked) {
        const fresh = signal.partsDue!.slice(marked).map((part) => ({
          part, spot, ...(optionLtp === undefined ? {} : { premium: optionLtp }),
        }));
        const done = await this.signals.findOneAndUpdate(
          { ...open, ...(marked ? { partMarks: { $size: marked } } : { partMarks: { $exists: false } }) },
          { $set: { partMarks: [...(signal.partMarks ?? []), ...fresh] } }, { returnDocument: 'after' },
        ).exec();
        if (done) await this.notify(done, alertText.parts(done, fresh.length));
        return;
      }
      if (messageTargetReached(signal, spot)) {
        const done = await this.signals.findOneAndUpdate(
          { ...open, alertTarget1Done: false }, { $set: { alertTarget1Done: true } }, { returnDocument: 'after' },
        ).exec();
        if (done) await this.notify(done, alertText.target1(done));
        return;
      }
      if (!firstTargetReached(signal, spot)) return;
      const done = await this.signals.findOneAndUpdate(
        { ...open, target1Done: false }, { $set: { target1Done: true, target1At: new Date(now * 1000) } }, { returnDocument: 'after' },
      ).exec();
      if (done) await this.notify(done, alertText.target1(done));
      return;
    }
    // The next morning's price says nothing about yesterday's exit.
    const exitSpot = reason === 'LATE_SQUARE_OFF' ? undefined : spot;
    const premiumAtExit = exitSpot === undefined ? undefined : await this.optionPrice(signal.optionKey);
    const done = await this.signals.findOneAndUpdate(open, {
      $set: {
        status: 'CLOSED', exitReason: reason, exitAt: new Date(now * 1000),
        ...(exitSpot === undefined ? {} : { spotAtExit: exitSpot, points: points(signal, exitSpot) }),
        ...(premiumAtExit === undefined ? {} : { premiumAtExit }),
      },
      ...(premiumAtExit === undefined ? {} : { $max: { premiumHigh: premiumAtExit } }),
    }, { returnDocument: 'after' }).exec();
    if (done) await this.notify(done, alertText.exit(done));
    if (done?.exitReason === 'TARGET' && done.freeMessageId !== undefined && !done.freeDone) {
      await this.freeTarget(done, done.premiumAtExit ?? done.premiumTarget!);
    }
  }

  /** The highest option price of an open signal, kept for the daily report. Written only when it rises. */
  private async trackHigh(signal: AlertSignalDocument, ltp: number): Promise<void> {
    if (!(ltp > 0) || (signal.premiumHigh !== undefined && ltp <= signal.premiumHigh)) return;
    await this.signals.updateOne({ _id: signal._id, status: 'OPEN' }, { $max: { premiumHigh: ltp } }).exec();
    signal.premiumHigh = ltp;
  }

  /** The free group of the signal's user, when its setting sends entries there. */
  private async freeChat(signal: AlertSignal): Promise<string> {
    if (!(await this.telegramOpen(signal.ownerId))) return '';
    const row = await this.settings.findById(signal.settingId).lean().exec();
    if (row?.sendFree === false) return '';
    return (await this.channels.findOne({ ownerId: signal.ownerId }).lean().exec())?.freeChatId ?? '';
  }

  /** Without the owner's permission nothing goes to Telegram; the signals stay on the page. */
  private async telegramOpen(ownerId: string): Promise<boolean> {
    return (await this.rules?.telegram(ownerId)) ?? true;
  }

  private async premiumLink(ownerId: string): Promise<string> {
    return (await this.channels.findOne({ ownerId }).lean().exec())?.premiumLink ?? '';
  }

  /**
   * Free group: the entry once the premium is FREE_STEP above it, then a reply for every FREE_STEP ("₹125 ++"), each
   * one even after a jump, until the target. Each step is claimed before it is sent, so a restart never repeats one.
   */
  private async followFree(signal: AlertSignalDocument, ltp: number): Promise<void> {
    const entry = Math.round(signal.premiumEntry!);
    // Without a target the steps simply go on.
    const target = signal.premiumTarget === undefined ? Infinity : Math.round(signal.premiumTarget);
    const reached = Math.floor((ltp - entry) / FREE_STEP);
    if (reached < 1 || reached <= signal.freeStep) {
      if (ltp < target || signal.freeMessageId === undefined) return;
    }
    if (!(await this.telegramOpen(signal.ownerId))) return;
    let link: string | undefined;
    if (signal.freeMessageId === undefined) {
      const claimed = await this.signals.findOneAndUpdate(
        { _id: signal._id, freeMessageId: { $exists: false } }, { $set: { freeMessageId: 0 } }, { returnDocument: 'after' },
      ).exec();
      if (!claimed) return;
      link = await this.premiumLink(signal.ownerId);
      const id = await this.sender.post(signal.freeChatId!, freeText.entry(signal, link));
      await this.signals.updateOne({ _id: signal._id }, { $set: { freeMessageId: id ?? 0 } }).exec();
      signal.freeMessageId = id ?? 0;
    }
    for (let step = signal.freeStep + 1; step <= reached; step += 1) {
      const level = entry + step * FREE_STEP;
      if (level >= target) break;
      const claimed = await this.signals.updateOne({ _id: signal._id, freeStep: step - 1 }, { $set: { freeStep: step } }).exec();
      if (!claimed.modifiedCount) return;
      signal.freeStep = step;
      await this.sender.post(signal.freeChatId!, freeText.rise(signal, level), signal.freeMessageId || undefined);
    }
    if (ltp >= target) await this.freeTarget(signal, target, link);
  }

  private async freeTarget(signal: AlertSignalDocument, price: number, link?: string): Promise<void> {
    if (!(await this.telegramOpen(signal.ownerId))) return;
    const claimed = await this.signals.updateOne({ _id: signal._id, freeDone: false }, { $set: { freeDone: true } }).exec();
    if (!claimed.modifiedCount) return;
    await this.sender.post(
      signal.freeChatId!, freeText.target(signal, price, link ?? await this.premiumLink(signal.ownerId)), signal.freeMessageId || undefined,
    );
  }

  /** The option's real price now; undefined when Upstox has none. Never stops an alert. */
  private async optionPrice(key?: string): Promise<number | undefined> {
    if (!key) return undefined;
    try {
      return (await this.upstox.prices([key])).get(key);
    } catch (error) {
      this.logger.warn(`No option price for an alert: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** Premiums for the message; empty without an option price, and the message shows index levels instead. */
  private async premiums(signal: AlertSignal, option: OptionContract, spot: number, now: number) {
    const ltp = await this.optionPrice(upstoxOptionKey(option));
    if (!ltp) return {};
    const plan = premiumPlan(
      option, spot, ltp, { stop: signal.spotStop, target1: signal.spotTarget1 ?? signal.alertTarget1, target: signal.spotTarget }, now,
    );
    return { premiumEntry: plan.entry, premiumStop: plan.stop, premiumTarget1: plan.target1, premiumTarget: plan.target };
  }

  /**
   * Estimated premiums for the signal card: the option nearest the entry, priced from its price now with the index at
   * `spot`. Empty when the option or its price is not known; the card then shows index levels.
   */
  private async setupPremiums(signal: AlertSignal, spot: number, now: number) {
    const option = await this.atm(signal.underlying, signal.spotEntry, signal.side, istClock(now).day);
    const ltp = option ? await this.optionPrice(upstoxOptionKey(option)) : undefined;
    if (!option || !ltp) return {};
    const plan = setupPremiumPlan(option, spot, ltp, {
      entry: signal.spotEntry, stop: signal.spotStop, target1: signal.spotTarget1 ?? signal.alertTarget1, target: signal.spotTarget,
    }, now);
    return {
      setupStrike: option.strike, setupPremiumEntry: plan.entry, setupPremiumStop: plan.stop,
      setupPremiumTarget1: plan.target1, setupPremiumTarget: plan.target,
    };
  }

  /** The option is only named in the message, so not knowing it must not stop the alert. */
  private async atm(underlying: string, spot: number, side: 'BUY' | 'SELL', day: string) {
    try {
      const [{ id }] = this.brokers.list();
      return await this.brokers.get(id).atmOption(underlying as Underlying, spot, side === 'BUY' ? 'CE' : 'PE', day);
    } catch (error) {
      this.logger.warn(`No option for ${underlying}: ${String(error)}`);
      return undefined;
    }
  }

  private async scan(now: number): Promise<void> {
    const rows = await this.settings.find({ enabled: true }).exec();
    const fetched = new Map<string, Bar[]>();
    for (const row of rows) {
      const due = lastClosedBarStart(now - CANDLE_DELAY, row.timeframe);
      if (due === null || due <= row.lastBarTime) continue;
      const days = findStrategy(row.strategyId)?.lookbackDays;
      const key = `${row.underlying}:${row.timeframe}:${days ?? ''}`;
      if (now < (this.candleRetryAt.get(key) ?? 0)) continue;
      const allowed = await this.access.check(row.ownerId, PLAN_CHECK_MS);
      if (allowed === null) continue;
      if (!allowed) {
        await this.settings.updateOne(
          { _id: row._id }, { $set: { lastBarTime: due, lastError: 'Your plan does not include India strategy alerts.' } },
        ).exec();
        continue;
      }
      if (this.rules && !(await this.rules.allows(row.ownerId, 'INDIA', row.strategyId))) {
        await this.settings.updateOne({ _id: row._id }, { $set: { lastBarTime: due, lastError: STRATEGY_OFF } }).exec();
        continue;
      }
      if (!fetched.has(key)) {
        try {
          fetched.set(key, await this.upstox.liveCandles(row.underlying as Underlying, row.timeframe as Timeframe, now, days));
        } catch (error) {
          this.candleRetryAt.set(key, now + 30);
          const message = error instanceof Error ? error.message : String(error);
          if (row.lastError !== message) await this.settings.updateOne({ _id: row._id }, { $set: { lastError: message } }).exec();
          continue;
        }
      }
      await this.evaluate(row, fetched.get(key)!.filter((bar) => bar.time <= due), due, now, key);
    }
  }

  /** When the setting's last signal of today ended (epoch seconds), 0 without one, null while one is waiting or open. */
  private async freeFrom(settingId: string, now: number): Promise<number | null> {
    const today = await this.signals
      .find({ settingId, $or: [{ tradingDay: istClock(now).day }, { status: { $in: ['WAITING', 'OPEN'] } }] })
      .lean<Array<AlertSignal & { updatedAt: Date }>>().exec();
    if (today.some((signal) => signal.status === 'WAITING' || signal.status === 'OPEN')) return null;
    return Math.max(0, ...today.map((signal) => (signal.exitAt ?? signal.updatedAt).getTime() / 1000));
  }

  /** Side of the signal still waiting or open, if any. */
  private async activeSide(settingId: string): Promise<'BUY' | 'SELL' | undefined> {
    return (await this.signals.findOne({ settingId, status: { $in: ['WAITING', 'OPEN'] } }).lean().exec())?.side;
  }

  /** Same steps as EngineService.evaluate, with a signal instead of a paper trade. */
  private async evaluate(row: AlertSettingDocument, bars: Bar[], due: number, now: number, retryKey: string) {
    if (bars[bars.length - 1]?.time !== due) {
      // Old candles must never create an alert. Ask again soon, then once a minute (exchange holiday).
      const late = now - (due + row.timeframe * 60);
      this.candleRetryAt.set(retryKey, now + (late < 60 ? 5 : 60));
      return;
    }
    const fresh = now - due < row.timeframe * 120;
    const strategy = findStrategy(row.strategyId);
    const freeFrom = strategy?.oneAtATime ? await this.freeFrom(String(row._id), now) : 0;
    if (fresh && strategy?.flips && freeFrom === null) {
      const side = await this.activeSide(String(row._id));
      const next = side && strategy.evaluate(bars, { slBufferPoints: row.slBufferPoints }, 0);
      if (next && next.side !== side) {
        // The signal on the other side is still being closed: the candle is not marked as seen, so it is asked again.
        this.candleRetryAt.set(retryKey, now + 2);
        return;
      }
    }
    let setup = fresh && freeFrom !== null
      ? strategy?.evaluate(bars, { slBufferPoints: row.slBufferPoints }, freeFrom) ?? null
      : null;
    if (setup && strategy?.expiryDayOnly?.some((one) => one === row.underlying)) {
      const option = await this.atm(row.underlying, setup.entry, setup.side, istClock(now).day);
      // Not known whether today is expiry day: the candle is not marked as seen, so it is asked again.
      if (!option) {
        this.candleRetryAt.set(retryKey, now + 5);
        return;
      }
      if (option.expiry !== istClock(now).day) setup = null;
    }
    if (setup) {
      // Upsert on (setting, candle): a restart in the middle cannot create or announce it twice.
      const result = await this.signals.updateOne({ settingId: String(row._id), barTime: setup.barTime }, {
        $setOnInsert: {
          ownerId: row.ownerId, strategyId: row.strategyId, underlying: row.underlying, timeframe: row.timeframe,
          side: setup.side, tradingDay: istClock(now).day, status: 'WAITING', entryType: setup.entryType ?? 'STOP',
          spotEntry: setup.entry, spotStop: setup.stopLoss,
          ...(setup.target === undefined ? {} : {
            spotTarget: setup.target,
            ...(setup.target1 === undefined
              ? { alertTarget1: messageTarget1(setup.entry, setup.stopLoss, setup.target) }
              : { spotTarget1: setup.target1 }),
          }),
          target1Done: false, exitRequested: false, lots: row.lots ?? 1,
        },
      }, { upsert: true }).exec();
      if (result.upsertedCount) {
        const filter = { settingId: String(row._id), barTime: setup.barTime };
        const found = await this.signals.findOne(filter).exec();
        const estimate = found ? await this.setupPremiums(found, bars[bars.length - 1].close, now) : {};
        const signal = found && Object.keys(estimate).length
          ? await this.signals.findOneAndUpdate(filter, { $set: estimate }, { returnDocument: 'after' }).exec()
          : found;
        if (signal) await this.notify(signal, alertText.setup(signal), row);
      }
    }
    await this.settings.updateOne({ _id: row._id, lastBarTime: { $lt: due } }, { $set: { lastBarTime: due } }).exec();
  }

  /**
   * The row's own chat, else the user's default. The first message (the signal card) is remembered and the later ones
   * reply to it. A missing chat or a failed send is shown on the row.
   */
  private async notify(signal: AlertSignalDocument, text: string, known?: AlertSettingDocument | null): Promise<void> {
    const row = known ?? await this.settings.findById(signal.settingId).exec();
    if (!(await this.telegramOpen(signal.ownerId))) {
      if (row?.lastError) await this.settings.updateOne({ _id: row._id }, { $set: { lastError: '' } }).exec();
      return;
    }
    const chat = signal.paidChatId || row?.telegramChatId
      || (await this.channels.findOne({ ownerId: signal.ownerId }).lean().exec())?.telegramChatId || '';
    const id = chat ? await this.sender.post(chat, text, signal.paidChatId === chat ? signal.paidMessageId || undefined : undefined) : null;
    if (id !== null && signal.paidMessageId === undefined) {
      await this.signals.updateOne({ _id: signal._id, paidMessageId: { $exists: false } }, { $set: { paidChatId: chat, paidMessageId: id } }).exec();
    }
    const problem = !chat ? 'Add a Telegram chat ID to receive these alerts.'
      : id !== null ? '' : 'The last Telegram message could not be sent. Check the chat ID and that the bot is in the chat.';
    if (row && row.lastError !== problem) await this.settings.updateOne({ _id: row._id }, { $set: { lastError: problem } }).exec();
  }
}

/**
 * TP1 at 1:1 (as far from the entry as the stop loss), on the index's price step; TP2 is the strategy's target (1:2 for
 * most). When the target is nearer than 1:1, TP1 is halfway to it.
 */
export function messageTarget1(entry: number, stop: number, target: number): number {
  const oneToOne = 2 * entry - stop;
  const level = Math.abs(oneToOne - entry) < Math.abs(target - entry) ? oneToOne : (entry + target) / 2;
  return Math.round(level * 20) / 20;
}

/** An open signal whose free group still waits for the entry, a rise or the target. */
function followsFree(signal: AlertSignal): boolean {
  return signal.status === 'OPEN' && Boolean(signal.freeChatId) && !signal.freeDone && Boolean(signal.optionKey)
    && signal.premiumEntry !== undefined && (signal.premiumTarget !== undefined || signal.spotTarget === undefined);
}

/** The message-only TP1 was reached now (and not before). */
function messageTargetReached(signal: AlertSignal, spot: number | undefined): boolean {
  if (spot === undefined || signal.spotTarget1 !== undefined || signal.alertTarget1 === undefined || signal.alertTarget1Done) return false;
  return signal.side === 'BUY' ? spot >= signal.alertTarget1 : spot <= signal.alertTarget1;
}

/** Index points for or against; with TP1 reached, half was booked there. */
export function points(signal: AlertSignal, exitSpot: number): number {
  const sign = signal.side === 'BUY' ? 1 : -1;
  const from = signal.spotAtEntry ?? signal.spotEntry;
  const marks = signal.partMarks ?? [];
  const out = marks.length ? averageExit(lotsOf(signal), marks.map((mark) => mark.spot), exitSpot)
    : signal.target1Done && signal.spotTarget1 !== undefined ? (signal.spotTarget1 + exitSpot) / 2 : exitSpot;
  return Math.round((out - from) * sign * 100) / 100;
}
