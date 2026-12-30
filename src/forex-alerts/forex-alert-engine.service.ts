import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { CANDLESTICK_AUTO_TRADE_COMMENT } from '../auto-trade/auto-trade-order.constants';
import { partialCloseVolume } from '../auto-trade/profit-protect.util';
import { mergeLiveStrategyParams } from '../auto-trade/auto-trade-trailing.util';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { defaultCandlestickStrategyConfig } from '../candlestick-strategies/candlestick-strategy.catalog';
import { CandlestickStrategyId, minutesToTimeframe } from '../candlestick-strategies/candlestick-strategy.types';
import { DynamicTakeProfitService } from '../candlestick-strategies/core/dynamic-take-profit.service';
import { PipCalculationService } from '../candlestick-strategies/core/pip-calculation.service';
import { RiskRewardCalculationService } from '../candlestick-strategies/core/risk-reward.service';
import { SwingDetectionService } from '../candlestick-strategies/core/swing-detection.service';
import { TimeframeBasedSlService } from '../candlestick-strategies/core/timeframe-sl.service';
import { SignalGenerationEngine } from '../candlestick-strategies/engines/signal-generation.engine';
import { StrategyAccessService } from '../access/strategy-access.service';
import { STRATEGY_OFF } from '../access/strategy-access.util';
import { AlertSender } from '../india/alerts/alert-sender.service';
import { evaluateStrategyLive } from '../strategies/live-strategy-evaluation';
import { slTrailReached, slTrailStep } from '../strategies/sl-trail';
import { StrategyId } from '../strategies/strategy.types';
import { ForexAlertAccess } from './forex-alert-access.service';
import { forexFreeText, forexText } from './forex-alert-messages';
import {
  betterHigh, decideOpen, decideWaiting, freeStepPips, isMarketOpen, markOf, messageTarget1, pipSizeOf, pipsOf, planFromEvaluation,
  roundPrice, target1Reached, Tick,
} from './forex-alert-rules';
import { breakevenAfterTarget1, findForexAlertStrategy } from './forex-alert-strategies';
import {
  ForexAlertChannel, ForexAlertSetting, ForexAlertSettingDocument, ForexAlertSignal, ForexAlertSignalDocument,
} from './forex-alert.schemas';
import { ForexMarketService } from './forex-market.service';

const FOLLOW_MS = 5_000;
const SCAN_EVERY_S = 20;
/** A waiting setup ends after this many of its candles. */
const WAIT_CANDLES = 10;
const PLAN_CHECK_MS = 60_000;
/** SL trail: after this many refusals the lot is held whole; its SL still moves. */
const STEP_TRIES = 3;

type NewSignal = Pick<ForexAlertSignal, 'side' | 'entry' | 'stop' | 'target1' | 'target1Own' | 'target' | 'target3' | 'entryType' | 'key'>
  & { expiresAt?: number };

const istDay = (now: number) => new Date(now * 1000 + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * Telegram alerts of every forex strategy. Candles and prices come from the owner's MT5 account, or from
 * free data while that is not connected (then no MT5 order is placed); engines are evaluated
 * with the same code as AI auto trade (evaluateStrategyLive), candlestick patterns with the candlestick
 * engine. Paid group: the card, then replies (ACTIVE, TP1, exit). Free group: the entry once FREE_STEP in profit,
 * "++" replies, the target. Only candlestick rows with MT5 auto trade place an order.
 */
@Injectable()
export class ForexAlertEngineService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ForexAlertEngineService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private lastScan = 0;
  private readonly candles: SignalGenerationEngine;
  /** The engines' live evaluation (a field so tests can give their own). */
  evaluateLive = evaluateStrategyLive;

  constructor(
    @InjectModel(ForexAlertChannel.name) private readonly channels: Model<ForexAlertChannel>,
    @InjectModel(ForexAlertSetting.name) private readonly settings: Model<ForexAlertSetting>,
    @InjectModel(ForexAlertSignal.name) private readonly signals: Model<ForexAlertSignal>,
    private readonly market: ForexMarketService,
    private readonly access: ForexAlertAccess,
    private readonly sender: AlertSender,
    private readonly brokerAccounts: BrokerAccountService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {
    const pip = new PipCalculationService();
    const rr = new RiskRewardCalculationService(pip);
    this.candles = new SignalGenerationEngine(
      pip, new TimeframeBasedSlService(pip), new DynamicTakeProfitService(pip, rr, new SwingDetectionService()), rr,
    );
  }

  onModuleInit() {
    if (process.env.NODE_ENV === 'test' || process.env.FOREX_ALERTS_DISABLED === 'true') return;
    this.timer = setInterval(() => void this.tick().catch((error) => this.logger.warn(`Forex alerts: ${String(error)}`)), FOLLOW_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** `now` is epoch seconds (a parameter so tests can set the clock). A pass still running is not started again. */
  async tick(now = Date.now() / 1000): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.follow(now);
      await this.followMt5Steps(now);
      if (isMarketOpen(now) && now - this.lastScan >= SCAN_EVERY_S) {
        this.lastScan = now;
        await this.scan(now);
      }
    } finally {
      this.running = false;
    }
  }

  // ── Following waiting and open signals ──────────────────────────────────────────────────────────────────────

  private async follow(now: number): Promise<void> {
    const active = await this.signals.find({ status: { $in: ['WAITING', 'OPEN'] } }).exec();
    if (!active.length) return;
    const ticks = new Map<string, Tick>();
    for (const symbol of new Set(active.map((signal) => signal.symbol))) {
      try {
        ticks.set(symbol, await this.market.tick(symbol));
      } catch (error) {
        this.logger.warn(`No price for ${symbol}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const signal of active) {
      const tick = ticks.get(signal.symbol);
      // Without a price nothing is decided, except closing at the week end.
      if (!tick && isMarketOpen(now)) continue;
      const known = tick ?? { bid: signal.entry, ask: signal.entry };
      if (signal.status === 'WAITING') await this.followWaiting(signal, known, now);
      else await this.followOpen(signal, known, now);
    }
  }

  private async followWaiting(signal: ForexAlertSignalDocument, tick: Tick, now: number) {
    const waiting = { _id: signal._id, status: 'WAITING' as const };
    if (this.rules && !(await this.rules.allows(signal.ownerId, 'FOREX', signal.strategyId))) {
      // Switched off by the owner: a setup that has not entered yet ends without a message.
      await this.signals.updateOne(waiting, { $set: { status: 'CANCELLED', exitReason: 'STOPPED', exitAt: new Date(now * 1000) } }).exec();
      return;
    }
    const decision = decideWaiting(signal, tick, now);
    if (decision === 'WAIT') return;
    if (decision !== 'ENTER') {
      const done = await this.signals.findOneAndUpdate(
        waiting, { $set: { status: 'CANCELLED', exitReason: decision, exitAt: new Date(now * 1000) } }, { returnDocument: 'after' },
      ).exec();
      if (done) await this.notify(done, forexText.cancelled(done));
      return;
    }
    const freeChatId = await this.freeChat(signal);
    const done = await this.signals.findOneAndUpdate(
      waiting, { $set: { status: 'OPEN', entryAt: new Date(now * 1000), priceHigh: signal.entry, ...(freeChatId ? { freeChatId } : {}) } }, { returnDocument: 'after' },
    ).exec();
    if (!done) return;
    await this.notify(done, forexText.active(done));
    await this.placeOrder(done);
  }

  private async followOpen(signal: ForexAlertSignalDocument, tick: Tick, now: number) {
    if (isMarketOpen(now)) {
      const high = betterHigh(signal, markOf(signal, tick));
      if (high !== undefined) {
        await this.signals.updateOne({ _id: signal._id, status: 'OPEN' }, { [signal.side === 'BUY' ? '$max' : '$min']: { priceHigh: high } }).exec();
        signal.priceHigh = high;
      }
    }
    if (signal.freeChatId && !signal.freeDone && isMarketOpen(now)) await this.followFree(signal, tick);
    const exit = decideOpen(signal, tick, now);
    if (!exit) {
      if (!target1Reached(signal, tick)) return;
      // Strategies that close half at TP1 move the stop to the entry there.
      const toEntry = breakevenAfterTarget1(signal.strategyId) ? { stop: signal.entry } : {};
      const done = await this.signals.findOneAndUpdate(
        { _id: signal._id, status: 'OPEN', target1Done: false }, { $set: { target1Done: true, ...toEntry } }, { returnDocument: 'after' },
      ).exec();
      if (done) await this.notify(done, forexText.target1(done));
      return;
    }
    const done = await this.signals.findOneAndUpdate({ _id: signal._id, status: 'OPEN' }, {
      $set: {
        status: 'CLOSED', exitReason: exit.reason, exitAt: new Date(now * 1000), exitPrice: exit.price, pips: pipsOf(signal, exit.price),
      },
    }, { returnDocument: 'after' }).exec();
    if (!done) return;
    await this.notify(done, forexText.exit(done));
    if (done.exitReason === 'TARGET' && done.freeMessageId !== undefined && !done.freeDone) await this.freeTarget(done, done.target);
  }

  /** The free group of the signal's user, when its setting sends entries there. */
  private async freeChat(signal: ForexAlertSignal): Promise<string> {
    if (!(await this.telegramOpen(signal.ownerId))) return '';
    const row = isValidObjectId(signal.settingId) ? await this.settings.findById(signal.settingId).lean().exec() : null;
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
   * Free group: the entry once the price is one step in profit ($2 gold, 10 pips others), then a reply for every
   * step, each one also after a jump, up to the target. Each step is claimed before it is sent, so none repeats.
   */
  private async followFree(signal: ForexAlertSignalDocument, tick: Tick): Promise<void> {
    const stepPips = freeStepPips(signal.symbol);
    const reached = Math.floor(pipsOf(signal, markOf(signal, tick)) / stepPips);
    if (reached < 1 || reached <= signal.freeStep || !(await this.telegramOpen(signal.ownerId))) return;
    if (signal.freeMessageId === undefined) {
      const claimed = await this.signals.findOneAndUpdate(
        { _id: signal._id, freeMessageId: { $exists: false } }, { $set: { freeMessageId: 0 } }, { returnDocument: 'after' },
      ).exec();
      if (!claimed) return;
      const id = await this.sender.post(signal.freeChatId!, forexFreeText.entry(signal, await this.premiumLink(signal.ownerId)));
      await this.signals.updateOne({ _id: signal._id }, { $set: { freeMessageId: id ?? 0 } }).exec();
      signal.freeMessageId = id ?? 0;
    }
    const dir = signal.side === 'BUY' ? 1 : -1;
    const step = (signal.pipSize || pipSizeOf(signal.symbol)) * stepPips;
    for (let n = signal.freeStep + 1; n <= reached; n += 1) {
      const level = roundPrice(signal.symbol, signal.entry + dir * n * step);
      if ((level - signal.target) * dir >= 0) break;
      const claimed = await this.signals.updateOne({ _id: signal._id, freeStep: n - 1 }, { $set: { freeStep: n } }).exec();
      if (!claimed.modifiedCount) return;
      signal.freeStep = n;
      await this.sender.post(signal.freeChatId!, forexFreeText.rise(signal, level), signal.freeMessageId || undefined);
    }
  }

  private async freeTarget(signal: ForexAlertSignalDocument, level: number): Promise<void> {
    if (!(await this.telegramOpen(signal.ownerId))) return;
    const claimed = await this.signals.updateOne({ _id: signal._id, freeDone: false }, { $set: { freeDone: true } }).exec();
    if (!claimed.modifiedCount) return;
    await this.sender.post(
      signal.freeChatId!, forexFreeText.target(signal, level, await this.premiumLink(signal.ownerId)), signal.freeMessageId || undefined,
    );
  }

  /** Candlestick rows with MT5 auto trade: a market order on the user's account at the entry. */
  private async placeOrder(signal: ForexAlertSignalDocument): Promise<void> {
    const row = isValidObjectId(signal.settingId) ? await this.settings.findById(signal.settingId).lean().exec() : null;
    if (!row?.mt5AutoTrade || findForexAlertStrategy(row.strategyId)?.kind !== 'candlestick') return;
    let set: Partial<ForexAlertSignal>;
    if ((await this.market.source(signal.symbol)) !== 'MT5') {
      set = { mt5Error: 'Not placed: the alert came from free prices. Orders need the MT5 price feed.' };
    } else if (!isValidObjectId(row.accountId)) {
      set = { mt5Error: 'Pick the MT5 account for auto trade.' };
    } else {
      try {
        const placed = await this.brokerAccounts.placeOrder(row.ownerId, row.accountId, {
          symbol: row.symbol, side: signal.side, volume: Math.min(Math.max(row.lots ?? 0.01, 0.01), 100),
          stopLoss: signal.stop, takeProfit: signal.target, comment: CANDLESTICK_AUTO_TRADE_COMMENT,
        });
        set = placed.execution.order ? {
          mt5Ticket: placed.execution.order,
          ...(row.slTrail ? {
            mt5AccountId: row.accountId, mt5Lots: Math.min(Math.max(row.lots ?? 0.01, 0.01), 100),
            mt5StepTarget: slTrailStep(signal.symbol, signal.entry, signal.target, signal.target),
          } : {}),
        } : { mt5Error: 'The broker returned no ticket.' };
      } catch (error) {
        set = { mt5Error: error instanceof Error ? error.message : String(error) };
      }
    }
    await this.signals.updateOne({ _id: signal._id }, { $set: set }).exec();
    if (set.mt5Error) await this.settings.updateOne({ _id: row._id }, { $set: { lastError: `MT5 order: ${set.mt5Error}` } }).exec();
  }

  /**
   * SL trail of candlestick MT5 orders (strategies/sl-trail.ts): halfway to the target half is closed and the SL of the
   * rest moves to the entry. SL and target are at the broker, so the position may outlive the signal; it is followed until
   * the SL has moved or the position is gone.
   */
  private async followMt5Steps(now: number): Promise<void> {
    if (!isMarketOpen(now)) return;
    const rows = await this.signals.find({ mt5StepTarget: { $exists: true }, mt5StepDone: { $ne: true } }).exec();
    for (const signal of rows) {
      try {
        await this.followMt5Step(signal);
      } catch (error) {
        this.logger.warn(`SL trail of MT5 ticket ${signal.mt5Ticket}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private async followMt5Step(signal: ForexAlertSignalDocument): Promise<void> {
    const save = async (set: Partial<ForexAlertSignal>) => {
      Object.assign(signal, set);
      await this.signals.updateOne({ _id: signal._id }, { $set: set }).exec();
    };
    const mark = markOf(signal, await this.market.tick(signal.symbol));
    const reached = signal.mt5HalfDone || signal.mt5StepTries || slTrailReached(signal.side, mark, signal.mt5StepTarget!);
    if (!reached) {
      // Ended at its SL or target: the position ended there too.
      if (signal.status === 'CLOSED' && (signal.exitReason === 'STOP_LOSS' || signal.exitReason === 'TARGET')) await save({ mt5StepDone: true });
      return;
    }
    const { ownerId, mt5AccountId: accountId } = signal;
    const ticket = signal.mt5Ticket!;
    const { positions } = await this.brokerAccounts.listOpenPositions(ownerId, accountId, { includeAccountSummary: false, fresh: true });
    const position = positions.find((row) => row.ticket === ticket);
    if (!position) {
      // Asked again on the next pass while the account is not connected: then the list is empty too.
      if (positions.length || signal.status === 'CLOSED') await save({ mt5StepDone: true });
      return;
    }
    if (!signal.mt5HalfDone) {
      const half = position.volume < signal.mt5Lots! - 0.0005 ? 0 : partialCloseVolume(position.volume, 50);
      const tries = (signal.mt5StepTries ?? 0) + 1;
      await save({ mt5StepTries: tries });
      try {
        if (half > 0) await this.brokerAccounts.closePosition(ownerId, accountId!, { ticket, volume: half });
        await save({ mt5HalfDone: true });
      } catch (error) {
        this.logger.warn(`SL trail could not close half of MT5 ticket ${ticket}: ${error instanceof Error ? error.message : String(error)}`);
        if (tries >= STEP_TRIES) await save({ mt5HalfDone: true });
      }
    }
    const entry = position.priceOpen;
    const dir = signal.side === 'BUY' ? 1 : -1;
    if ((mark - entry) * dir <= 0) await this.brokerAccounts.closePosition(ownerId, accountId!, { ticket, volume: 0 });
    else if (!((position.stopLoss ?? 0) > 0) || (position.stopLoss! - entry) * dir < 0) {
      await this.brokerAccounts.modifyOrder(ownerId, accountId!, { ticket, stopLoss: entry });
    }
    if (signal.mt5HalfDone || (mark - entry) * dir <= 0) await save({ mt5StepDone: true });
  }

  // ── Finding new signals ─────────────────────────────────────────────────────────────────────────────────────

  private async scan(now: number): Promise<void> {
    const rows = await this.settings.find({ enabled: true }).exec();
    if (!rows.length) return;
    if ((await this.market.source()) === 'OFF') {
      await this.showError(rows, 'The forex price feed is not connected yet (owner MT5 account).');
      return;
    }
    const groups = new Map<string, ForexAlertSettingDocument[]>();
    for (const row of rows) groups.set(`${row.symbol}:${row.timeframe}`, [...(groups.get(`${row.symbol}:${row.timeframe}`) ?? []), row]);
    for (const group of groups.values()) {
      const { symbol, timeframe } = group[0];
      let closed: number | undefined;
      try {
        const bars = await this.market.bars(symbol, timeframe, 3);
        closed = bars[bars.length - 2]?.time;
      } catch (error) {
        await this.showError(group, `No ${symbol} candles: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      if (!closed) continue;
      for (const row of group) {
        if (closed <= row.lastBarTime) continue;
        // A new row starts with the next candle, not with the one that closed before it was added.
        if (row.lastBarTime === 0) {
          await this.settings.updateOne({ _id: row._id, lastBarTime: 0 }, { $set: { lastBarTime: closed } }).exec();
          continue;
        }
        try {
          await this.evaluate(row, closed, now);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (row.lastError !== message) await this.settings.updateOne({ _id: row._id }, { $set: { lastError: message } }).exec();
        }
      }
    }
  }

  private async showError(rows: ForexAlertSettingDocument[], message: string) {
    const ids = rows.filter((row) => row.lastError !== message).map((row) => row._id);
    if (ids.length) await this.settings.updateMany({ _id: { $in: ids } }, { $set: { lastError: message } }).exec();
  }

  private async evaluate(
    row: ForexAlertSettingDocument, closed: number, now: number,
  ) {
    const seen = { $set: { lastBarTime: closed, lastError: '' } };
    const allowed = await this.access.check(row.ownerId, PLAN_CHECK_MS);
    if (allowed === null) return;
    if (!allowed) {
      await this.settings.updateOne({ _id: row._id }, { $set: { lastBarTime: closed, lastError: 'Your plan does not include forex strategy alerts.' } }).exec();
      return;
    }
    if (this.rules && !(await this.rules.allows(row.ownerId, 'FOREX', row.strategyId))) {
      await this.settings.updateOne({ _id: row._id }, { $set: { lastBarTime: closed, lastError: STRATEGY_OFF } }).exec();
      return;
    }
    const strategy = findForexAlertStrategy(row.strategyId);
    const busy = await this.signals.exists({ settingId: String(row._id), status: { $in: ['WAITING', 'OPEN'] } });
    if (!strategy || busy) {
      await this.settings.updateOne({ _id: row._id }, seen).exec();
      return;
    }
    const found = strategy.kind === 'candlestick'
      ? await this.candlestickSignal(row, now)
      : await this.engineSignal(row, closed, now);
    if (found) {
      const pipSize = pipSizeOf(row.symbol);
      const market = found.entryType === 'MARKET';
      const freeChatId = market ? await this.freeChat({ settingId: String(row._id), ownerId: row.ownerId } as ForexAlertSignal) : '';
      // Upsert on (setting, key): a restart in the middle cannot create or announce it twice.
      const result = await this.signals.updateOne({ settingId: String(row._id), key: found.key }, {
        $setOnInsert: {
          ownerId: row.ownerId, strategyId: row.strategyId, symbol: row.symbol, timeframe: row.timeframe, tradingDay: istDay(now),
          ...found, pipSize, status: market ? 'OPEN' : 'WAITING', target1Done: false, freeStep: 0, freeDone: false,
          ...(market ? { entryAt: new Date(now * 1000) } : {}), ...(freeChatId ? { freeChatId } : {}),
        },
      }, { upsert: true }).exec();
      if (result.upsertedCount) {
        await this.settings.updateOne({ _id: row._id, lastBarTime: { $lt: closed } }, { $set: { lastBarTime: closed } }).exec();
        const signal = await this.signals.findOne({ settingId: String(row._id), key: found.key }).exec();
        if (signal) {
          // notify() shows a failed send on the row.
          await this.notify(signal, market ? forexText.active(signal) : forexText.setup(signal), row);
          if (market) await this.placeOrder(signal);
        }
        return;
      }
    }
    await this.settings.updateOne({ _id: row._id, lastBarTime: { $lt: closed } }, seen).exec();
  }

  /** An engine's live signal on the closed candle: a market entry, or a setup that waits for its break. */
  private async engineSignal(
    row: ForexAlertSettingDocument, closed: number, now: number,
  ): Promise<NewSignal | null> {
    const strategyId = row.strategyId as StrategyId;
    const tick = await this.market.tick(row.symbol);
    const { evaluation } = await this.evaluateLive({
      strategyId,
      symbol: row.symbol,
      timeframe: row.timeframe,
      params: mergeLiveStrategyParams(strategyId, { strategyId }, {}),
      tick,
      load: (timeframe, maxBars) => this.market.bars(row.symbol, timeframe, maxBars),
    });
    const plan = planFromEvaluation(row.symbol, evaluation, tick);
    const target3 = evaluation.messageTarget3 === undefined ? {} : { target3: evaluation.messageTarget3 };
    const { pending } = evaluation;
    if (!plan && pending) {
      return {
        side: pending.side, entry: pending.entry, stop: pending.stopLoss, target1: pending.takeProfit1, target1Own: true,
        target: pending.takeProfit2, ...target3, entryType: 'STOP', key: pending.key,
        // Counted from the candle that just closed, so broker server time does not matter.
        expiresAt: Math.floor(now) + Math.max(0, pending.expiresAt - closed - row.timeframe * 60),
      };
    }
    if (!plan) return null;
    return { ...plan, ...target3, entryType: 'MARKET', key: evaluation.alertKey ?? `${closed}:${plan.side}` };
  }

  /** A candlestick pattern on the closed candle: waits for its breakout (or retest). */
  private async candlestickSignal(
    row: ForexAlertSettingDocument, now: number,
  ): Promise<NewSignal | null> {
    const config = {
      ...defaultCandlestickStrategyConfig(row.strategyId as CandlestickStrategyId),
      enabled: true, symbol: row.symbol, timeframe: minutesToTimeframe(row.timeframe),
    };
    const bars = await this.market.bars(row.symbol, row.timeframe, 400);
    if (bars.length < 5) return null;
    const pip = pipSizeOf(row.symbol);
    const pattern = this.candles.scanPattern(config, bars, pip);
    const payload = pattern ? this.candles.buildExecutableSignal(pattern, config, bars, pip) : null;
    if (!payload || payload.finalTakeProfit === null) return null;
    const side = payload.signalType;
    return {
      side, entry: payload.entryPrice, stop: payload.stopLoss, target: payload.finalTakeProfit,
      target1: messageTarget1(row.symbol, payload.entryPrice, payload.stopLoss, payload.finalTakeProfit), target1Own: false,
      entryType: config.entryMode === 'RETEST' ? 'LIMIT' : 'STOP', key: payload.signalId,
      expiresAt: Math.floor(now) + WAIT_CANDLES * row.timeframe * 60,
    };
  }

  /**
   * The row's own chat, else the user's default. The first message (the card) is remembered and the later ones reply
   * to it. A missing chat or a failed send is shown on the row.
   */
  private async notify(signal: ForexAlertSignalDocument, text: string, known?: ForexAlertSettingDocument | null): Promise<void> {
    const row = known ?? (isValidObjectId(signal.settingId) ? await this.settings.findById(signal.settingId).exec() : null);
    if (!(await this.telegramOpen(signal.ownerId))) {
      if (row?.lastError) await this.settings.updateOne({ _id: row._id }, { $set: { lastError: '' } }).exec();
      return;
    }
    const chat = signal.paidChatId || row?.telegramChatId
      || (await this.channels.findOne({ ownerId: signal.ownerId }).lean().exec())?.telegramChatId || '';
    const id = chat ? await this.sender.post(chat, text, signal.paidChatId === chat ? signal.paidMessageId || undefined : undefined) : null;
    if (id !== null && signal.paidMessageId === undefined) {
      await this.signals.updateOne({ _id: signal._id, paidMessageId: { $exists: false } }, { $set: { paidChatId: chat, paidMessageId: id } }).exec();
      signal.paidChatId = chat;
      signal.paidMessageId = id;
    }
    const problem = !chat ? 'Add a Telegram chat ID to receive these alerts.'
      : id !== null ? '' : 'The last Telegram message could not be sent. Check the chat ID and that the bot is in the chat.';
    if (row && row.lastError !== problem) await this.settings.updateOne({ _id: row._id }, { $set: { lastError: problem } }).exec();
  }
}
