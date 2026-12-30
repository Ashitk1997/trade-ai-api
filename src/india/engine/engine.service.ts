import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { STRATEGY_OFF } from '../../access/strategy-access.util';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { BrokerRegistry } from '../broker/broker.registry';
import {
  BrokerAdapter, BrokerAuthError, BrokerCredentials, InstrumentRef, LOOKBACK_DAYS, OptionContract, priceKey, Underlying,
} from '../broker/broker.types';
import { decrypt, encrypt, indiaEncryptionKey } from '../common/encryption';
import { IndiaAccessService } from '../common/india-access.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { isEntryAllowed, isSessionOpen, istClock, lastClosedBarStart } from '../market/session';
import { findStrategy } from '../strategy/strategy.registry';
import { Bar, optionsOf, Setup, StrategyContext, Timeframe } from '../strategy/strategy.types';
import { withLevels } from '../strategy/target';
import { tokenExpiry } from './accounts.service';
import { heldByOrders, LiveContext, LiveOrdersService } from './live-orders.service';
import { lotsOfPart, readPartExits } from './part-exits';
import { decideExit, decideWaiting, entryReached, firstTargetReached, nextTrailStop } from './rules';
import { BrokerAccount, BrokerAccountDocument, Deployment, DeploymentDocument, Trade, TradeDocument } from './schemas';

const RENEW_BEFORE_MS = 6 * 3_600_000;
const RENEW_RETRY_MS = 600_000;
/** Seconds after a candle closes before asking the broker for it. */
const CANDLE_DELAY = 2;
const PLAN_CHECK_MS = 60_000;
/** How often each customer's strategies are checked for setups that wait for others but not for them. */
const CATCH_UP_S = 10;
/** Customers with the same waiting setup it is worked out from, at most. */
const CATCH_UP_SOURCES = 5;

/**
 * The only code that opens or closes trades. IndiaWorkerService calls it each second. For each connected account:
 * 1. price the index and open options in one quote call, then enter or exit;
 * 2. when a candle has just closed, let each enabled strategy look for a setup.
 * When the plan has ended nothing new is opened; open trades are still managed to their exit.
 * Live trades (mode LIVE) make the same decisions with real orders, in LiveOrdersService.
 */
@Injectable()
export class EngineService {
  private readonly logger = new Logger(EngineService.name);
  private readonly busy = new Set<string>();
  /** Keyed by account id; `cipher` ties the pause to one token, so a reconnect is tried at once. */
  private readonly paused = new Map<string, { cipher: string; until: number }>();
  private readonly renewTriedAt = new Map<string, number>();
  private readonly candleRetryAt = new Map<string, number>();
  private readonly caughtUpAt = new Map<string, number>();

  constructor(
    @InjectModel(BrokerAccount.name, INDIA_CONNECTION) private readonly accounts: Model<BrokerAccount>,
    @InjectModel(Deployment.name, INDIA_CONNECTION) private readonly deployments: Model<Deployment>,
    @InjectModel(Trade.name, INDIA_CONNECTION) private readonly trades: Model<Trade>,
    private readonly brokers: BrokerRegistry,
    private readonly config: ConfigService,
    private readonly access: IndiaAccessService,
    private readonly live: LiveOrdersService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  /** The unique indexes prevent duplicate trades, so wait for them before trading. */
  async prepare(): Promise<void> {
    await Promise.all([this.accounts.init(), this.deployments.init(), this.trades.init()]);
  }

  /** Starts one pass per account. An account whose last pass is still running is skipped. */
  async tick(): Promise<void> {
    for (const account of await this.accounts.find().exec()) void this.runGuarded(account);
  }

  private async runGuarded(account: BrokerAccountDocument): Promise<void> {
    const key = String(account._id);
    const pause = this.paused.get(key);
    if (this.busy.has(key) || (pause?.cipher === account.tokenCipher && Date.now() < pause.until)) return;
    this.busy.add(key);
    try {
      const now = Date.now() / 1000;
      await this.runAccount(account, now);
      // Outside the session no broker call was made, so a stored login error still stands.
      if (account.lastError && isSessionOpen(now)) await this.setAccountError(account, '');
    } catch (error) {
      const wait = error instanceof BrokerAuthError ? 60_000 : 5_000;
      this.paused.set(key, { cipher: account.tokenCipher, until: Date.now() + wait });
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Account ${key}: ${message}`);
      await this.setAccountError(account, message).catch(() => undefined);
    } finally {
      this.busy.delete(key);
    }
  }

  private setAccountError(account: BrokerAccountDocument, lastError: string) {
    return this.accounts
      .updateOne({ _id: account._id, tokenCipher: account.tokenCipher }, { $set: { lastError } })
      .exec();
  }

  /** One pass for one account. `now` is epoch seconds (a parameter so tests can set the clock). */
  async runAccount(account: BrokerAccountDocument, now: number): Promise<void> {
    const broker = this.brokers.get(account.brokerId);
    const credentials: BrokerCredentials = {
      clientId: account.clientId,
      accessToken: decrypt(account.tokenCipher, indiaEncryptionKey(this.config)),
    };
    await this.renewIfNeeded(account, broker, credentials);
    if (!isSessionOpen(now)) return;
    const planAllowed = await this.access.check(account.ownerId, PLAN_CHECK_MS);
    const liveAllowed = await this.access.liveAllowed(account.ownerId, PLAN_CHECK_MS);
    await this.manageTrades(account, broker, credentials, now, planAllowed, liveAllowed);
    if (planAllowed && isEntryAllowed(now)) {
      await this.scan(account, broker, credentials, now, liveAllowed);
      await this.catchUp(account, broker, credentials, now, liveAllowed);
    }
  }

  private async renewIfNeeded(account: BrokerAccountDocument, broker: BrokerAdapter, credentials: BrokerCredentials) {
    const left = account.tokenExpiresAt.getTime() - Date.now();
    if (!broker.renewToken || left > RENEW_BEFORE_MS || left <= 0) return;
    const key = String(account._id);
    if (Date.now() - (this.renewTriedAt.get(key) ?? 0) < RENEW_RETRY_MS) return;
    this.renewTriedAt.set(key, Date.now());
    try {
      const token = await broker.renewToken(credentials);
      const previous = account.tokenCipher;
      credentials.accessToken = token;
      account.tokenCipher = encrypt(token, indiaEncryptionKey(this.config));
      account.tokenExpiresAt = tokenExpiry(token);
      // Only replace the token we renewed: the user may have saved a newer one meanwhile.
      await this.accounts.updateOne(
        { _id: account._id, tokenCipher: previous },
        { $set: { tokenCipher: account.tokenCipher, tokenExpiresAt: account.tokenExpiresAt } },
      ).exec();
    } catch (error) {
      this.logger.warn(`Token renewal failed for account ${key}: ${String(error)}`);
    }
  }

  private async manageTrades(
    account: BrokerAccountDocument, broker: BrokerAdapter, credentials: BrokerCredentials, now: number,
    planAllowed: boolean | null, liveAllowed = false,
  ) {
    const active = await this.trades.find({ ownerId: account.ownerId, status: { $in: ['WAITING', 'OPEN'] } }).exec();
    if (!active.length) return;
    await this.readParts(account, broker, credentials, active, now);
    const open = await this.rules?.of(account.ownerId);
    // A strategy the platform owner switched off buys nothing more, like one the user stopped.
    const enabled = new Set(
      (await this.deployments.find({ ownerId: account.ownerId, enabled: true }).select('_id strategyId').lean().exec())
        .filter((row) => open?.allows('INDIA', row.strategyId) ?? true)
        .map((row) => String(row._id)),
    );
    const indexOf = (trade: Trade) => broker.indexRef(trade.underlying as Underlying);
    const optionOf = (trade: Trade): InstrumentRef => ({ segment: trade.optionSegment!, id: trade.optionId! });
    const prices = await broker.prices(credentials, [
      ...active.map(indexOf),
      ...active.filter((trade) => trade.status === 'OPEN').map(optionOf),
    ]);

    const entering: Array<{ trade: TradeDocument; option: OptionContract; spot: number }> = [];
    const liveTrades = active.filter((trade) => trade.mode === 'LIVE');
    const ctx: LiveContext | null = liveTrades.length ? {
      account, broker, credentials, now, planAllowed, enabled, liveAllowed,
      halted: await this.dailyLossReached(account, liveTrades, prices, now),
    } : null;
    for (const trade of active) {
      const spot = prices.get(priceKey(indexOf(trade)));
      if (trade.mode === 'LIVE') {
        await this.live.manage(trade, spot, trade.status === 'OPEN' ? prices.get(priceKey(optionOf(trade))) : undefined, ctx!);
        continue;
      }
      if (trade.status === 'OPEN') {
        await this.manageOpen(trade, spot, prices.get(priceKey(optionOf(trade))), now);
        continue;
      }
      const decision = planAllowed === false ? 'PLAN_ENDED'
        : enabled.has(trade.deploymentId) ? decideWaiting(trade, spot, now) : 'STOPPED';
      // Plan unknown (billing could not be read): keep the setup, but buy nothing.
      if (decision === 'WAIT' || (decision === 'ENTER' && !planAllowed)) continue;
      if (decision !== 'ENTER') {
        await this.trades.updateOne(
          { _id: trade._id, status: 'WAITING' },
          { $set: { status: 'CANCELLED', exitReason: decision } },
        ).exec();
        continue;
      }
      try {
        const option = await broker.atmOption(
          trade.underlying as Underlying, spot!, trade.side === 'BUY' ? 'CE' : 'PE', istClock(now).day,
        );
        entering.push({ trade, option, spot: spot! });
      } catch (error) {
        // One index without contracts must not stop the exits of other trades. Retried on the next pass.
        this.logger.warn(`No option for ${trade.underlying}: ${String(error)}`);
      }
    }
    if (entering.length) await this.enter(broker, credentials, entering, now);
  }

  /**
   * Open trades of strategies with their own exits: reads the candles that closed since the last look and saves what
   * must be sold. Without candles the stop and 3:15 still work, and it is asked again a few seconds later.
   */
  private async readParts(
    account: BrokerAccountDocument, broker: BrokerAdapter, credentials: BrokerCredentials, active: TradeDocument[], now: number,
  ): Promise<void> {
    const fetched = new Map<string, Bar[]>();
    for (const trade of active) {
      const strategy = findStrategy(trade.strategyId);
      if (trade.status !== 'OPEN' || !strategy?.partExits || trade.partExit) continue;
      const due = lastClosedBarStart(now - CANDLE_DELAY, trade.timeframe);
      if (due === null || due <= (trade.partsReadTo ?? trade.barTime)) continue;
      const days = strategy.lookbackDays ?? LOOKBACK_DAYS;
      const key = `parts:${String(account._id)}:${trade.underlying}:${trade.timeframe}:${days}`;
      if (now < (this.candleRetryAt.get(key) ?? 0)) continue;
      try {
        if (!fetched.has(key)) {
          fetched.set(key, await broker.candles(credentials, trade.underlying as Underlying, trade.timeframe as Timeframe, now, days));
        }
        const state = readPartExits(strategy, trade, fetched.get(key)!, due);
        if (!state) {
          this.candleRetryAt.set(key, now + 5);
          continue;
        }
        await this.trades.updateOne({ _id: trade._id, status: 'OPEN' }, { $set: state }).exec();
        trade.set(state);
      } catch (error) {
        this.candleRetryAt.set(key, now + 5);
        this.logger.warn(`No candles for the exits of ${trade.underlying}: ${String(error)}`);
      }
    }
  }

  /**
   * Live: true once today's live loss, booked plus open, reaches the user's limit. Then live trades are sold and none
   * is bought until tomorrow. The day is saved, so a restart keeps it.
   */
  private async dailyLossReached(
    account: BrokerAccountDocument, live: TradeDocument[], prices: Map<string, number>, now: number,
  ): Promise<boolean> {
    const today = istClock(now).day;
    if (account.liveHaltedDay === today) return true;
    const booked = await this.trades.aggregate<{ pnl: number }>([
      { $match: { ownerId: account.ownerId, mode: 'LIVE', status: 'CLOSED', tradingDay: today, pnl: { $type: 'number' } } },
      { $group: { _id: null, pnl: { $sum: '$pnl' } } },
    ]).exec();
    let total = booked[0]?.pnl ?? 0;
    for (const trade of live) {
      if (trade.status !== 'OPEN' || trade.entryPrice === undefined) continue;
      const price = prices.get(priceKey({ segment: trade.optionSegment!, id: trade.optionId! }));
      if (price !== undefined) total += (price - trade.entryPrice) * heldByOrders(trade);
      if (trade.target1Price !== undefined) total += (trade.target1Price - trade.entryPrice) * (trade.target1Quantity ?? 0);
    }
    if (total > -account.liveMaxDailyLoss) return false;
    await this.accounts.updateOne({ _id: account._id }, { $set: { liveHaltedDay: today } }).exec();
    this.logger.warn(`Account ${String(account._id)}: daily live loss limit reached (₹${Math.round(total)}).`);
    return true;
  }

  /** Paper fill: buys at the option's last traded price. Without a price the setup keeps waiting. */
  private async enter(
    broker: BrokerAdapter,
    credentials: BrokerCredentials,
    entering: Array<{ trade: TradeDocument; option: OptionContract; spot: number }>,
    now: number,
  ) {
    const prices = await broker.prices(credentials, entering.map(({ option }) => option));
    for (const { trade, option, spot } of entering) {
      const price = prices.get(priceKey(option));
      if (price === undefined) continue;
      await this.trades.updateOne({ _id: trade._id, status: 'WAITING' }, {
        $set: {
          status: 'OPEN',
          optionSegment: option.segment,
          optionId: option.id,
          optionSymbol: option.symbol,
          optionType: option.optionType,
          strike: option.strike,
          expiry: option.expiry,
          quantity: trade.lots * option.lotSize,
          spotAtEntry: spot,
          lastSpot: spot,
          entryPrice: price,
          lastPrice: price,
          premiumHigh: price,
          entryAt: new Date(now * 1000),
        },
      }).exec();
    }
  }

  private async manageOpen(trade: TradeDocument, spot: number | undefined, price: number | undefined, now: number) {
    const open = { _id: trade._id, status: 'OPEN' as const };
    const exitAt = new Date(now * 1000);
    if (trade.expiry! < istClock(now).day) {
      // The app was down at expiry: the result is unknown, so no profit or loss is invented.
      await this.trades.updateOne(open, { $set: { status: 'CLOSED', exitReason: 'EXPIRED_NO_PRICE', exitAt } }).exec();
      return;
    }
    if (price === undefined) return;
    const reason = decideExit(trade, spot, now);
    if (!reason && (trade.partsDue?.length ?? 0) > (trade.partSales?.length ?? 0)) {
      await this.sellParts(trade, price, exitAt);
      return;
    }
    if (!reason && firstTargetReached(trade, spot)) {
      // Whole lots only: 1 lot cannot be halved, so it is held and only the stop moves to the entry.
      const half = Math.floor(trade.lots / 2) * (trade.quantity! / trade.lots);
      await this.trades.updateOne({ ...open, target1Done: false }, {
        $set: {
          target1Done: true, target1At: exitAt, ...(half ? { target1Quantity: half, target1Price: price } : {}), lastPrice: price,
        },
        $max: { premiumHigh: price },
      }).exec();
      return;
    }
    if (!reason) {
      const trailStop = nextTrailStop(trade, spot);
      const spotMoved = spot !== undefined && spot !== trade.lastSpot;
      if (price !== trade.lastPrice || trailStop !== undefined || spotMoved) {
        await this.trades.updateOne(open, {
          $set: { lastPrice: price, ...(spotMoved ? { lastSpot: spot } : {}), ...(trailStop === undefined ? {} : { trailStop }) },
          $max: { premiumHigh: price },
        }).exec();
      }
      return;
    }
    const sold = trade.target1Quantity ?? 0;
    const gain = (price - trade.entryPrice!) * (trade.quantity! - sold)
      + (sold ? (trade.target1Price! - trade.entryPrice!) * sold : 0);
    const pnl = Math.round(gain * 100) / 100;
    await this.trades.updateOne(open, {
      $set: { status: 'CLOSED', exitReason: reason, exitPrice: price, lastPrice: price, spotAtExit: spot, exitAt, pnl },
      $max: { premiumHigh: price },
    }).exec();
  }

  /** Sells every part that is due and not sold yet. */
  private async sellParts(trade: TradeDocument, price: number, at: Date): Promise<void> {
    const before = trade.partSales ?? [];
    const lotSize = trade.quantity! / trade.lots;
    const partSales = [...before, ...trade.partsDue!.slice(before.length).map((part, i) => (
      { part, at, quantity: lotsOfPart(trade.lots, before.length + i) * lotSize, price }))];
    const sold = partSales.reduce((sum, sale) => sum + sale.quantity, 0);
    const value = partSales.reduce((sum, sale) => sum + sale.quantity * sale.price, 0);
    await this.trades.updateOne(
      { _id: trade._id, status: 'OPEN', ...(before.length ? { partSales: { $size: before.length } } : { partSales: { $exists: false } }) },
      { $set: { partSales, target1Quantity: sold, target1Price: value / sold, lastPrice: price }, $max: { premiumHigh: price } },
    ).exec();
  }

  private async scan(
    account: BrokerAccountDocument, broker: BrokerAdapter, credentials: BrokerCredentials, now: number, liveAllowed = false,
  ) {
    const rows = await this.deployments.find({ ownerId: account.ownerId, enabled: true }).exec();
    const open = await this.rules?.of(account.ownerId);
    const fetched = new Map<string, Bar[]>();
    for (const row of rows) {
      const due = lastClosedBarStart(now - CANDLE_DELAY, row.timeframe);
      if (due === null || due <= row.lastBarTime) continue;
      if (open && !open.allows('INDIA', row.strategyId)) {
        await this.deployments.updateOne({ _id: row._id }, { $set: { lastBarTime: due, lastError: STRATEGY_OFF } }).exec();
        continue;
      }
      const days = findStrategy(row.strategyId)?.lookbackDays ?? LOOKBACK_DAYS;
      const key = `${String(account._id)}:${row.underlying}:${row.timeframe}:${days}`;
      if (!fetched.has(key)) {
        if (now < (this.candleRetryAt.get(key) ?? 0)) continue;
        fetched.set(
          key,
          await broker.candles(credentials, row.underlying as Underlying, row.timeframe as Timeframe, now, days),
        );
      }
      await this.evaluate(account, broker, row, fetched.get(key)!.filter((bar) => bar.time <= due), due, now, key, liveAllowed);
    }
  }

  /**
   * When the strategy's last trade of today ended (epoch seconds), 0 without one. Null while one is waiting or open, and
   * when today's trades have reached `maxTrades`.
   */
  private async freeFrom(deploymentId: string, now: number, maxTrades = 0): Promise<number | null> {
    const today = await this.trades
      .find({ deploymentId, $or: [{ tradingDay: istClock(now).day }, { status: { $in: ['WAITING', 'OPEN'] } }] })
      .lean<Array<Trade & { updatedAt: Date }>>().exec();
    if (today.some((trade) => trade.status === 'WAITING' || trade.status === 'OPEN')) return null;
    if (maxTrades > 0 && today.filter((trade) => trade.status === 'CLOSED').length >= maxTrades) return null;
    return Math.max(0, ...today.map((trade) => (trade.exitAt ?? trade.updatedAt).getTime() / 1000));
  }

  /** Side of the trade still waiting or open, if any. */
  private async activeSide(deploymentId: string): Promise<'BUY' | 'SELL' | undefined> {
    return (await this.trades.findOne({ deploymentId, status: { $in: ['WAITING', 'OPEN'] } }).lean().exec())?.side;
  }

  /**
   * For a strategy that reverses: its own trade still waiting or open, the last setup of today, and whether today is
   * expiry day. Null when the broker could not say which expiry is the nearest.
   */
  private async reverseContext(
    broker: BrokerAdapter, row: DeploymentDocument, bars: Bar[], now: number, retryKey: string,
  ): Promise<{ context: StrategyContext; active?: TradeDocument } | null> {
    const today = istClock(now).day;
    const underlying = row.underlying as Underlying;
    let expiryDay: boolean;
    try {
      expiryDay = (await broker.atmOption(underlying, bars[bars.length - 1].close, 'CE', today)).expiry === today;
    } catch (error) {
      this.logger.warn(`No option for ${row.underlying}: ${String(error)}`);
      this.candleRetryAt.set(retryKey, now + 5);
      return null;
    }
    const mine = await this.trades
      .find({ deploymentId: String(row._id), $or: [{ tradingDay: today }, { status: { $in: ['WAITING', 'OPEN'] } }] })
      .exec();
    const active = mine.find((trade) => (trade.status === 'WAITING' || trade.status === 'OPEN') && !trade.exitRequested);
    const todays = mine.filter((trade) => trade.tradingDay === today).map((trade) => trade.barTime);
    return {
      context: {
        underlying, expiryDay, openSide: active?.side, ...(todays.length ? { lastSetupAt: Math.max(...todays) } : {}),
      },
      active,
    };
  }

  /** The strategy turned to the other side: a waiting setup is cancelled, an open trade is sold (exit REVERSED). */
  private async reverseTrade(trade: TradeDocument): Promise<void> {
    if (trade.status === 'WAITING' && !trade.liveStep) {
      await this.trades.updateOne(
        { _id: trade._id, status: 'WAITING', liveStep: { $exists: false } },
        { $set: { status: 'CANCELLED', exitReason: 'REVERSED' } },
      ).exec();
      return;
    }
    // Open, or a live buy order already sent: it is sold (or cancelled) on the next pass.
    await this.trades.updateOne(
      { _id: trade._id, status: { $in: ['WAITING', 'OPEN'] } },
      { $set: { exitRequested: true, reversed: true } },
    ).exec();
  }

  private async evaluate(
    account: BrokerAccountDocument, broker: BrokerAdapter, row: DeploymentDocument, bars: Bar[], due: number, now: number, retryKey: string,
    liveAllowed = false,
  ) {
    // A live strategy that may not trade live now makes no setup at all, not a paper one in its place.
    if (row.mode === 'LIVE' && !liveAllowed) {
      await this.deployments.updateOne({ _id: row._id }, {
        $set: { lastBarTime: due, lastError: 'Live trading is not open for this account. Switch the strategy to paper.' },
      }).exec();
      return;
    }
    if (bars[bars.length - 1]?.time !== due) {
      // Old candles must never create a trade. Ask again soon, then once a minute (exchange holiday).
      const late = now - (due + row.timeframe * 60);
      this.candleRetryAt.set(retryKey, now + (late < 60 ? 5 : 60));
      if (late >= 60 && !row.lastError) {
        await this.deployments.updateOne(
          { _id: row._id },
          { $set: { lastError: 'No fresh candle from the broker (market holiday, or a data delay).' } },
        ).exec();
      }
      return;
    }
    // A candle that arrived more than one candle late is marked as seen but not traded.
    const fresh = now - due < row.timeframe * 120;
    const strategy = findStrategy(row.strategyId);
    if (fresh && strategy?.feature && !(await this.access.fusionAllowed(row.ownerId, Boolean(row.staff), PLAN_CHECK_MS))) {
      await this.deployments.updateOne({ _id: row._id }, {
        $set: { lastBarTime: due, lastError: `Your plan does not include ${strategy.name}.` },
      }).exec();
      return;
    }
    let reverse: { context: StrategyContext; active?: TradeDocument } | null = null;
    if (fresh && strategy?.reverses) {
      reverse = await this.reverseContext(broker, row, bars, now, retryKey);
      // Not known whether today is expiry day: the candle is not marked as seen, so it is asked again.
      if (!reverse) return;
    }
    const freeFrom = strategy?.oneAtATime ? await this.freeFrom(String(row._id), now, row.maxTradesPerDay) : 0;
    if (fresh && strategy?.flips && freeFrom === null) {
      const side = await this.activeSide(String(row._id));
      const next = side && strategy.evaluate(bars, { slBufferPoints: row.slBufferPoints, ...optionsOf(row) }, 0);
      if (next && next.side !== side) {
        // The trade on the other side is still being closed: the candle is not marked as seen, so it is asked again.
        this.candleRetryAt.set(retryKey, now + 2);
        return;
      }
    }
    let setup = fresh && freeFrom !== null
      ? strategy?.evaluate(bars, { slBufferPoints: row.slBufferPoints, entryUntil: row.entryUntil, ...optionsOf(row) }, freeFrom, reverse?.context) ?? null
      : null;
    if (setup && strategy?.expiryDayOnly?.some((one) => one === row.underlying)) {
      const today = istClock(now).day;
      try {
        const { expiry } = await broker.atmOption(
          row.underlying as Underlying, setup.entry, setup.side === 'BUY' ? 'CE' : 'PE', today,
        );
        if (expiry !== today) setup = null;
      } catch (error) {
        // Not known whether today is expiry day: the candle is not marked as seen, so it is asked again.
        this.logger.warn(`No option for ${row.underlying}: ${String(error)}`);
        this.candleRetryAt.set(retryKey, now + 5);
        return;
      }
    }
    if (setup) setup = withLevels(setup, row);
    if (setup && reverse?.active) await this.reverseTrade(reverse.active);
    if (setup) {
      await this.saveSetup(account, row, setup, now);
    }
    await this.deployments.updateOne({ _id: row._id }, { $set: { lastBarTime: due, lastError: '' } }).exec();
  }

  private async saveSetup(account: BrokerAccountDocument, row: DeploymentDocument, setup: Setup, now: number): Promise<void> {
    // Upsert on (deployment, candle): a restart in the middle cannot create the setup twice.
    await this.trades.updateOne({ deploymentId: String(row._id), barTime: setup.barTime }, {
      $setOnInsert: {
        ownerId: account.ownerId,
        brokerId: account.brokerId,
        mode: row.mode === 'LIVE' ? 'LIVE' : 'PAPER',
        strategyId: row.strategyId,
        underlying: row.underlying,
        timeframe: row.timeframe,
        side: setup.side,
        tradingDay: istClock(now).day,
        status: 'WAITING',
        entryType: setup.entryType ?? 'STOP',
        spotEntry: setup.entry,
        spotStop: setup.stopLoss,
        ...(setup.cancelAt === undefined ? {} : { spotCancel: setup.cancelAt }),
        ...(setup.target1 === undefined ? {} : { spotTarget1: setup.target1 }),
        ...(setup.target === undefined ? {} : { spotTarget: setup.target }),
        ...(row.trailDistanceR === undefined ? {} : {
          trailStartR: row.trailStartR, trailDistanceR: row.trailDistanceR, trailRemoveTarget: row.trailRemoveTarget,
        }),
        lots: row.lots,
        exitRequested: false,
      },
    }, { upsert: true }).exec();
  }

  /**
   * Customers with the same strategy get the same setups. One this customer missed (the strategy was switched on later, an
   * earlier trade was still open, a candle came too late) is added while it still waits for another customer and the
   * index has not reached its entry. It is worked out again from the candles with this customer's own settings.
   *
   * Never twice: a setup of that candle this customer already had, also one cancelled or refused, is not made again,
   * and the unique index on (deployment, candle) holds that after a restart too.
   */
  private async catchUp(
    account: BrokerAccountDocument, broker: BrokerAdapter, credentials: BrokerCredentials, now: number, liveAllowed: boolean,
  ): Promise<void> {
    const key = String(account._id);
    const last = this.caughtUpAt.get(key);
    if (last !== undefined && now >= last && now - last < CATCH_UP_S) return;
    this.caughtUpAt.set(key, now);
    const open = await this.rules?.of(account.ownerId);
    const rows = (await this.deployments.find({ ownerId: account.ownerId, enabled: true }).exec())
      .filter((row) => open?.allows('INDIA', row.strategyId) ?? true)
      // India Fusion AI follows its own live calls; its setups are bought at once and never wait.
      .filter((row) => !findStrategy(row.strategyId)?.reverses && (row.mode !== 'LIVE' || liveAllowed));
    if (!rows.length) return;
    const today = istClock(now).day;
    const waiting = await this.trades.find({
      tradingDay: today, status: 'WAITING', ownerId: { $ne: account.ownerId }, strategyId: { $in: rows.map((row) => row.strategyId) },
      entryType: { $ne: 'MARKET' }, liveStep: { $exists: false }, 'orders.0': { $exists: false },
    }).sort({ barTime: -1 }).lean().exec();
    for (const row of rows) {
      let note = '';
      /** Per candle: settled, or how many customers' setups were tried. */
      const tried = new Map<number, number>();
      for (const other of waiting) {
        if (other.strategyId !== row.strategyId || other.underlying !== row.underlying || other.timeframe !== row.timeframe) continue;
        // The normal look at that candle comes first.
        const count = tried.get(other.barTime) ?? 0;
        if (other.barTime > row.lastBarTime || count >= CATCH_UP_SOURCES) continue;
        try {
          const result = await this.addMissed(account, broker, credentials, row, other, now);
          // Not found from this customer's trades of the day: another one's may give it.
          tried.set(other.barTime, result === 'NOT_FOUND' ? count + 1 : CATCH_UP_SOURCES);
          if (result === 'NOT_FOUND') continue;
          if (result === 'ADDED') {
            note = '';
            break;
          }
          note ||= result;
        } catch (error) {
          if (error instanceof BrokerAuthError) throw error;
          this.logger.warn(`Missed setup of ${row.strategyId} ${row.underlying}: ${String(error)}`);
        }
      }
      if (note !== (row.note ?? '')) await this.deployments.updateOne({ _id: row._id }, { $set: { note } }, { timestamps: false }).exec();
    }
  }

  /** ADDED, NOT_FOUND (the strategy does not give it here), or a note for the user why it is not added ('' = nothing to say). */
  private async addMissed(
    account: BrokerAccountDocument, broker: BrokerAdapter, credentials: BrokerCredentials, row: DeploymentDocument, other: Trade, now: number,
  ): Promise<string> {
    const strategy = findStrategy(row.strategyId);
    const deploymentId = String(row._id);
    if (!strategy || await this.trades.exists({ deploymentId, barTime: other.barTime }).exec()) return '';
    const candles = await broker.candles(
      credentials, row.underlying as Underlying, row.timeframe as Timeframe, now, strategy.lookbackDays ?? LOOKBACK_DAYS,
    );
    // Seen as the other customer's strategy saw it: after its trades that had ended before this candle was read.
    const ended = (await this.trades
      .find({ deploymentId: other.deploymentId, tradingDay: other.tradingDay, barTime: { $lt: other.barTime } })
      .lean<Array<Trade & { updatedAt: Date }>>().exec())
      .map((trade) => (trade.exitAt ?? trade.updatedAt).getTime() / 1000)
      .filter((at) => at <= other.barTime + other.timeframe * 60);
    const found = strategy.evaluate(
      candles.filter((bar) => bar.time <= other.barTime),
      { slBufferPoints: row.slBufferPoints, entryUntil: row.entryUntil, ...optionsOf(row) },
      strategy.oneAtATime ? Math.max(0, ...ended) : 0,
    );
    if (!found || found.barTime !== other.barTime || found.side !== other.side) return 'NOT_FOUND';
    const setup = withLevels(found, row);
    if (setup.entryType === 'MARKET') return '';
    const levels = { side: setup.side, entryType: setup.entryType ?? 'STOP' as const, spotEntry: setup.entry };
    const cancelAt = setup.cancelAt ?? setup.stopLoss;
    const over = (price: number) => entryReached(levels, price) || (setup.side === 'BUY' ? price <= cancelAt : price >= cancelAt);
    // Reached at any time since: buying now would be late.
    if (candles.some((bar) => bar.time > other.barTime && (over(bar.high) || over(bar.low)))) return '';
    const index = broker.indexRef(row.underlying as Underlying);
    const spot = (await broker.prices(credentials, [index])).get(priceKey(index));
    if (spot === undefined || over(spot)) return '';
    if (strategy.oneAtATime && await this.freeFrom(deploymentId, now, row.maxTradesPerDay) === null) {
      return await this.activeSide(deploymentId)
        ? 'A new setup is waiting, but this strategy takes one trade at a time and an earlier one is still running.'
        : 'A new setup is waiting, but the trades per day you allow are used up.';
    }
    await this.saveSetup(account, row, setup, now);
    this.logger.log(`Added a missed setup: ${row.strategyId} ${row.underlying} ${row.timeframe}m.`);
    return 'ADDED';
  }
}
