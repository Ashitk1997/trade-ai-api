import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { LlmService } from '../../fusion-agent/llm/llm.service';
import { AlertChannel } from '../alerts/alert.schemas';
import { telegramChatIdsMatch } from '../../telegram-group-signals/telegram-chat-id.util';
import { DEFAULT_LOT_SIZE } from '../alerts/alert-report';
import { premiumPlan } from '../alerts/alert-premium';
import { AlertSender } from '../alerts/alert-sender.service';
import { OptionChain, UpstoxIndex } from '../backtest/upstox-index';
import { UNDERLYINGS, Underlying } from '../broker/broker.types';
import { IndiaAccessService } from '../common/india-access.service';
import { INDIA_CONNECTION } from '../india-database.module';
import { isSessionOpen, istClock, lastClosedBarStart, SESSION_CLOSE } from '../market/session';
import { fusionAlertText, fusionExitText, fusionReportText, fusionTarget1Text } from './fusion-messages';
import { fusionReportCaption, fusionReportPng } from './fusion-report';
import { fusionExit, fusionResult, fusionStats, seesTrade } from './fusion-trades';
import {
  atr, combine, indexLevels, newsScore, NewsPart, optionScore, OptionPart, technicalScore,
} from './fusion-scores';
import { type FusionMessage,
  AlertUntil, DEFAULT_ALERT_UNTIL, DEFAULT_FUSION_INDICES, FusionExitReason, IndiaFusionSetting, IndiaFusionSnapshot, IndiaFusionTrade,
} from './fusion.schema';
import { shouldAlert, untilSeconds } from './fusion-rules';
import { indiaHeadlines } from './india-news';

export { shouldAlert, untilSeconds };

/** Scans wait this long after a 5-minute candle closes, so Upstox has its last minute. */
const SCAN_DELAY_S = 20;
/** Open paper trades are checked this often. */
const FOLLOW_S = 5;
/** A customer's plan is read again after this long. */
const PLAN_CHECK_MS = 5 * 60_000;

export type FusionSnapshotData = Omit<IndiaFusionSnapshot, 'alerted' | 'source'>;

export interface FusionSettingView {
  enabled: boolean;
  underlyings: string[];
  telegramChatId: string;
  aiExplain: boolean;
  /** No new alert from this IST time: 13:00, 15:15 or 15:30. */
  alertUntil: AlertUntil;
  /** At TP1 the stop loss of the paper trade moves to the entry. */
  slTrail: boolean;
  lastError: string;
}

/**
 * India Fusion AI agent, phase 1: every 5 minutes in market hours it scores NIFTY, BANKNIFTY and SENSEX from index
 * candles, the option chain and Indian market news, and sends a Telegram alert when a new BUY CE / BUY PE decision
 * appears. Alerts only: it never trades. Only platform staff use it for now.
 */
@Injectable()
export class FusionService {
  private readonly logger = new Logger(FusionService.name);
  private lastBar = 0;
  private scanning = false;
  private following = false;
  private followedAt = 0;
  private reporting = false;
  /** Where headlines come from; tests replace it. */
  headlines: (nowMs: number) => Promise<Array<{ title: string; source: string; url?: string; publishedAt?: string }>> = indiaHeadlines;

  constructor(
    @InjectModel(IndiaFusionSetting.name, INDIA_CONNECTION) private readonly settings: Model<IndiaFusionSetting>,
    @InjectModel(IndiaFusionSnapshot.name, INDIA_CONNECTION) private readonly snapshots: Model<IndiaFusionSnapshot>,
    @InjectModel(AlertChannel.name, INDIA_CONNECTION) private readonly channels: Model<AlertChannel>,
    @InjectModel(IndiaFusionTrade.name, INDIA_CONNECTION) private readonly trades: Model<IndiaFusionTrade>,
    private readonly upstox: UpstoxIndex,
    private readonly sender: AlertSender,
    @Optional() private readonly llm?: LlmService,
    @Optional() private readonly access?: IndiaAccessService,
    /** Who may send to Telegram. Tests leave it out: everybody. */
    private readonly rules?: StrategyAccessService,
  ) {}

  /** Owners who may get alerts now: staff, and customers whose plan includes India Fusion AI. */
  private async allowed<T extends Pick<IndiaFusionSetting, 'ownerId' | 'staff'>>(owners: T[]): Promise<T[]> {
    if (!this.access) return owners;
    const out: T[] = [];
    for (const owner of owners) if (await this.access.fusionAllowed(owner.ownerId, Boolean(owner.staff), PLAN_CHECK_MS)) out.push(owner);
    return out;
  }

  /**
   * Called every second by the India worker: follows open paper trades every 5 seconds, scans once per finished
   * 5-minute candle, and sends the day's paper-trade report after the close.
   */
  async tick(now = Math.floor(Date.now() / 1000)): Promise<void> {
    if (!this.upstox.configured()) return;
    await this.followTrades(now).catch((error) => this.logger.warn(`Fusion paper trades: ${String(error)}`));
    await this.scan(now);
    await this.sendReports(now).catch((error) => this.logger.warn(`Fusion report: ${String(error)}`));
  }

  private async scan(now: number): Promise<void> {
    if (this.scanning || !isSessionOpen(now)) return;
    const bar = lastClosedBarStart(now, 5);
    if (bar === null || bar === this.lastBar || now < bar + 300 + SCAN_DELAY_S) return;
    this.scanning = true;
    try {
      this.lastBar = bar;
      const owners = await this.allowed(await this.settings.find({ enabled: true }).lean().exec());
      if (!owners.length) return;
      const wanted = UNDERLYINGS.filter((underlying) => owners.some((owner) => owner.underlyings.includes(underlying)));
      for (const underlying of wanted) await this.scanOne(underlying, now, owners);
    } finally {
      this.scanning = false;
    }
  }

  private async scanOne(underlying: Underlying, now: number, owners: IndiaFusionSetting[]): Promise<void> {
    let data: FusionSnapshotData;
    try {
      data = await this.analyze(underlying, now);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Fusion ${underlying}: ${message}`);
      await this.settings.updateMany({ enabled: true, underlyings: underlying }, { lastError: `${underlying}: ${message}`.slice(0, 300) }).exec();
      return;
    }
    const previous = await this.snapshots.findOne({ underlying, tradingDay: data.tradingDay, source: 'SCAN' }).sort({ at: -1 }).lean().exec();
    // Each owner has an alert end of their own; the others still get it.
    const seconds = istClock(now).seconds;
    const targets = owners.filter((owner) => owner.underlyings.includes(underlying)
      && seconds < untilSeconds(owner.alertUntil ?? DEFAULT_ALERT_UNTIL));
    const side = data.decision === 'BUY_CE' ? 'CE' : 'PE';
    // One paper trade per index: a call on the side already open is not sent; the opposite call closes it first. With the
    // SL trail a trade can end earlier, so those owners have a trade of their own and nobody's switch changes another's.
    const groups: Array<{ slTrail: boolean; owners: IndiaFusionSetting[]; open: (IndiaFusionTrade & { _id: unknown }) | null }> = [];
    for (const slTrail of [false, true]) {
      const members = targets.filter((owner) => Boolean(owner.slTrail) === slTrail);
      if (!members.length) continue;
      const lastAlert = await this.snapshots.findOne({
        underlying, tradingDay: data.tradingDay, alerted: true, ...(slTrail ? {} : { trailOnly: { $ne: true } }),
      }).sort({ at: -1 }).lean().exec();
      const open = await this.trades.findOne({ underlying, status: 'OPEN', slTrail: slTrail ? true : { $ne: true } }).lean().exec();
      if (shouldAlert(data, previous?.decision, lastAlert?.at, now) && open?.optionType !== side) groups.push({ slTrail, owners: members, open });
    }
    if (groups.some((group) => group.owners.some((owner) => owner.aiExplain))) data.explanation = await this.explain(data);
    const saved = await this.snapshots.create({ ...data, source: 'SCAN', alerted: false });
    for (const group of groups) {
      if (group.open) await this.closeTrade(group.open, 'REVERSED', now);
      const { messages, shown } = await this.sendAlert(data, group.owners);
      if (shown) {
        const trailOnly = groups.every((row) => row.slTrail);
        await this.snapshots.updateOne({ _id: saved._id }, { alerted: true, ...(trailOnly ? { trailOnly } : {}) }).exec();
      }
      await this.openTrade(data, String(saved._id), messages, now, group.owners.map((owner) => owner.ownerId), group.slTrail);
    }
  }

  /** Sends an alert to the group of each owner. `shown`: somebody got it, in Telegram or on their page. */
  private async sendAlert(data: FusionSnapshotData, targets: IndiaFusionSetting[]): Promise<{ messages: FusionMessage[]; shown: boolean }> {
    const messages: FusionMessage[] = [];
    /** Owners without Telegram settings see the alert on their page only. */
    let onPageOnly = false;
    const text = fusionAlertText(data);
    for (const owner of targets) {
      if (!(await this.telegramOpen(owner.ownerId))) {
        onPageOnly = true;
        await this.settings.updateOne({ ownerId: owner.ownerId }, { lastError: '' }).exec();
        continue;
      }
      const chat = await this.chatOf(owner);
      const messageId = chat ? await this.sender.post(chat, text) : null;
      if (chat && messageId !== null) messages.push({ ownerId: owner.ownerId, chatId: chat, messageId });
      await this.settings.updateOne({ ownerId: owner.ownerId }, {
        lastError: messageId !== null ? '' : chat ? 'Telegram did not take the alert.' : 'No Telegram chat: set one here or in India alerts.',
      }).exec();
    }
    return { messages, shown: messages.length > 0 || onPageOnly };
  }

  private async telegramOpen(ownerId: string): Promise<boolean> {
    return (await this.rules?.telegram(ownerId)) ?? true;
  }

  private async chatOf(owner: Pick<IndiaFusionSetting, 'ownerId' | 'telegramChatId'>): Promise<string> {
    return owner.telegramChatId || (await this.channels.findOne({ ownerId: owner.ownerId }).lean().exec())?.telegramChatId || '';
  }

  /** Paper-buys the alert's ATM option at its price now. Without an option or a price there is no trade. */
  private async openTrade(
    data: FusionSnapshotData, snapshotId: string, messages: FusionMessage[], now: number, owners: string[], slTrail: boolean,
  ): Promise<void> {
    const plan = data.plan;
    if (!plan?.strike || !plan.optionType || !plan.optionKey || !data.expiry) {
      this.logger.warn(`Fusion ${data.underlying}: no option in the plan, no paper trade.`);
      return;
    }
    let premium = plan.premiumEntry;
    try {
      premium = (await this.upstox.prices([plan.optionKey])).get(plan.optionKey) ?? premium;
    } catch { /* the chain's price from the scan */ }
    if (!premium || premium <= 0) {
      this.logger.warn(`Fusion ${data.underlying}: no option price, no paper trade.`);
      return;
    }
    let lotSize = DEFAULT_LOT_SIZE[data.underlying];
    try {
      lotSize = (await this.upstox.optionLotSize(data.underlying as Underlying, now)) ?? lotSize;
    } catch { /* the usual lot size */ }
    await this.trades.create({
      snapshotId, underlying: data.underlying, tradingDay: data.tradingDay, optionType: plan.optionType, strike: plan.strike,
      expiry: data.expiry, optionKey: plan.optionKey, lotSize, status: 'OPEN', entryAt: now, spotEntry: data.spot,
      spotStop: plan.stop, spotTarget1: plan.target1, spotTarget2: plan.target2, premiumEntry: premium, premiumHigh: premium,
      lastPrice: premium, lastSpot: data.spot, target1Done: false, messages, owners,
      ...(slTrail ? { slTrail } : {}),
    });
  }

  /** Every 5 seconds: the index and option price of each open paper trade, TP1, and the exit. */
  private async followTrades(now: number): Promise<void> {
    if (this.following || Math.abs(now - this.followedAt) < FOLLOW_S) return;
    this.following = true;
    this.followedAt = now;
    try {
      const open = await this.trades.find({ status: 'OPEN' }).lean().exec();
      if (!open.length) return;
      const keys = [...new Set(open.flatMap((trade) => [this.upstox.indexKey(trade.underlying as Underlying), trade.optionKey]))];
      let prices = new Map<string, number>();
      try {
        prices = await this.upstox.prices(keys);
      } catch (error) {
        this.logger.warn(`Fusion prices: ${error instanceof Error ? error.message : String(error)}`);
      }
      for (const trade of open) {
        const spot = prices.get(this.upstox.indexKey(trade.underlying as Underlying));
        const ltp = prices.get(trade.optionKey);
        if (ltp !== undefined || spot !== undefined) {
          await this.trades.updateOne({ _id: trade._id }, {
            $set: { ...(ltp !== undefined ? { lastPrice: ltp } : {}), ...(spot !== undefined ? { lastSpot: spot } : {}) },
            ...(ltp !== undefined ? { $max: { premiumHigh: ltp } } : {}),
          }).exec();
        }
        const step = fusionExit(trade, spot, now);
        if (step.exit) {
          await this.closeTrade({ ...trade, lastPrice: ltp ?? trade.lastPrice, lastSpot: spot ?? trade.lastSpot }, step.exit, now);
        } else if (step.target1) {
          const marked = await this.trades.findOneAndUpdate({ _id: trade._id, target1Done: false }, { target1Done: true }).exec();
          if (marked) await this.reply(trade.messages, fusionTarget1Text({ ...trade, lastPrice: ltp ?? trade.lastPrice }));
        }
      }
    } finally {
      this.following = false;
    }
  }

  /** Closes a paper trade at its last option price, once, and replies to its alert. */
  private async closeTrade(trade: IndiaFusionTrade & { _id: unknown }, reason: FusionExitReason, now: number): Promise<void> {
    let price = trade.lastPrice;
    let spot = trade.lastSpot;
    if (reason === 'REVERSED') {
      try {
        const indexKey = this.upstox.indexKey(trade.underlying as Underlying);
        const prices = await this.upstox.prices([trade.optionKey, indexKey]);
        price = prices.get(trade.optionKey) ?? price;
        spot = prices.get(indexKey) ?? spot;
      } catch { /* the last price known */ }
    }
    const exit = price ?? trade.premiumEntry;
    const result = fusionResult(trade.underlying as Underlying, trade.lotSize, trade.premiumEntry, exit);
    const closed = await this.trades.findOneAndUpdate(
      { _id: trade._id, status: 'OPEN' },
      {
        $set: { status: 'CLOSED', exitAt: now, exitReason: reason, premiumExit: exit, spotExit: spot, ...result },
        $max: { premiumHigh: exit },
      },
      { new: true },
    ).lean().exec();
    if (closed) await this.reply(closed.messages, fusionExitText(closed));
  }

  private async reply(messages: FusionMessage[], text: string): Promise<void> {
    for (const { ownerId, chatId, messageId } of messages) {
      if (!ownerId || (await this.telegramOpen(ownerId))) await this.sender.post(chatId, text, messageId);
    }
  }

  /** After 15:30, once a day per owner: that day's paper trades of the owner's indices. Nothing on a day without trades. */
  private async sendReports(now: number): Promise<void> {
    const clock = istClock(now);
    if (this.reporting || clock.seconds < SESSION_CLOSE || clock.weekday === 0 || clock.weekday === 6) return;
    this.reporting = true;
    try {
      const owners = await this.allowed(await this.settings.find({ enabled: true, reportDay: { $ne: clock.day } }).lean().exec());
      if (!owners.length) return;
      if (await this.trades.exists({ tradingDay: clock.day, status: 'OPEN' })) return; // wait for the square-off
      const trades = await this.trades.find({ tradingDay: clock.day, status: 'CLOSED' }).sort({ entryAt: 1 }).lean().exec();
      for (const owner of owners) {
        const mine = trades.filter((trade) => ownTrade(owner, trade));
        const chat = mine.length && (await this.telegramOpen(owner.ownerId)) ? await this.chatOf(owner) : '';
        if (chat) await this.sendReport(chat, clock.day, mine);
        await this.settings.updateOne({ ownerId: owner.ownerId }, { reportDay: clock.day }).exec();
      }
    } finally {
      this.reporting = false;
    }
  }

  /** The /ai_report command: that day's closed paper trades of the indices this group gets alerts for. */
  async sendReportToChat(chatId: string, day: string): Promise<'SENT' | 'NOT_LINKED' | 'EMPTY' | 'OPEN' | 'FAILED'> {
    const linked: IndiaFusionSetting[] = [];
    for (const owner of await this.allowed(await this.settings.find({ enabled: true }).lean().exec())) {
      const chat = await this.chatOf(owner);
      if (!chat || !telegramChatIdsMatch(chat, chatId) || !(await this.telegramOpen(owner.ownerId))) continue;
      linked.push(owner);
    }
    if (!linked.some((owner) => owner.underlyings.length)) return 'NOT_LINKED';
    const mine = (await this.trades.find({ tradingDay: day }).sort({ entryAt: 1 }).lean().exec())
      .filter((trade) => linked.some((owner) => ownTrade(owner, trade)));
    const closed = mine.filter((trade) => trade.status === 'CLOSED');
    if (!closed.length) return mine.length ? 'OPEN' : 'EMPTY';
    return (await this.sendReport(chatId, day, closed)) ? 'SENT' : 'FAILED';
  }

  /** The day's report as a picture, like the India alerts report; as text when the picture could not be sent. */
  private async sendReport(chat: string, day: string, trades: IndiaFusionTrade[]): Promise<boolean> {
    const sent = await fusionReportPng(day, trades)
      .then((png) => this.sender.sendPhoto(chat, png, fusionReportCaption(day, trades), `india-fusion-ai-${day}.png`))
      .catch((error) => {
        this.logger.warn(`Fusion report picture: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      });
    return sent || Boolean(await this.sender.send(chat, fusionReportText(day, trades)));
  }

  /** Scores one index now. Fails only without candles; the option chain and the news are left out when missing. */
  async analyze(underlying: Underlying, now: number): Promise<FusionSnapshotData> {
    const [bars5, bars15, bars60] = await Promise.all([
      this.upstox.liveCandles(underlying, 5, now),
      this.upstox.liveCandles(underlying, 15, now),
      this.upstox.liveCandles(underlying, 60, now),
    ]);
    if (!bars5.length) throw new Error('Upstox sent no candles.');
    const day = istClock(now).day;
    const notes: string[] = [];
    let spot = bars5[bars5.length - 1].close;
    try {
      const key = this.upstox.indexKey(underlying);
      spot = (await this.upstox.prices([key])).get(key) ?? spot;
    } catch { /* the last candle's close will do */ }

    const technical = technicalScore(bars5, bars15, bars60);
    let chain: OptionChain | undefined;
    let options: OptionPart | null = null;
    let expiry: string | undefined;
    try {
      expiry = (await this.upstox.optionExpiries(underlying, now)).find((date) => date >= day);
      if (expiry) {
        chain = await this.upstox.optionChain(underlying, expiry);
        options = optionScore(chain, spot);
      }
    } catch (error) {
      notes.push('Option chain not available, scored without it.');
      this.logger.warn(`Fusion ${underlying} option chain: ${error instanceof Error ? error.message : String(error)}`);
    }
    let news: NewsPart | null = null;
    try {
      news = newsScore(await this.headlines(now * 1000), underlying);
    } catch { /* no news part */ }

    const expiryDay = expiry === day;
    if (expiryDay) notes.push('Expiry day: premiums move and decay fast; a call needs a higher score.');
    const combined = combine({ technical: technical.score, options: options?.score, news: news?.score }, expiryDay);
    const levels = indexLevels(underlying, combined.decision, spot, atr(bars5.slice(-40)));
    let plan: FusionSnapshotData['plan'];
    if (levels) {
      plan = { ...levels };
      const optionType = combined.decision === 'BUY_CE' ? 'CE' : 'PE';
      const row = chain?.rows.reduce<OptionChain['rows'][number] | undefined>(
        (best, item) => (!best || Math.abs(item.strike - spot) < Math.abs(best.strike - spot) ? item : best), undefined,
      );
      const ltp = optionType === 'CE' ? row?.call?.ltp : row?.put?.ltp;
      if (row && expiry) {
        plan.strike = row.strike;
        plan.optionType = optionType;
        const key = optionType === 'CE' ? row.call?.key : row.put?.key;
        if (key) plan.optionKey = key;
        if (ltp && ltp > 0) {
          try {
            const premiums = premiumPlan(
              { optionType, strike: row.strike, expiry }, spot, ltp,
              { stop: levels.stop, target1: levels.target1, target: levels.target2 }, now,
            );
            Object.assign(plan, {
              premiumEntry: round1(premiums.entry), premiumStop: round1(premiums.stop),
              premiumTarget1: round1(premiums.target1!), premiumTarget2: round1(premiums.target!),
            });
          } catch { /* index levels only */ }
        }
      }
    }
    return {
      underlying, tradingDay: day, at: now, decision: combined.decision, score: combined.score, confidence: combined.confidence,
      spot: Math.round(spot * 100) / 100, technical: technical.score, options: options?.score, news: news?.score,
      pcr: options?.pcr, support: options?.support, resistance: options?.resistance, expiryDay, expiry,
      reasons: { technical: technical.reasons, options: options?.reasons ?? [], news: news?.reasons ?? [], notes },
      headlines: (news?.headlines ?? []).map(({ title, source, url, tone }) => ({ title, source, url, tone })),
      plan, explanation: '',
    };
  }

  /** A short AI explanation when an LLM key is set; empty otherwise or when it fails. */
  private async explain(data: FusionSnapshotData): Promise<string> {
    if (!this.llm?.enabled) return '';
    const prompt = [
      `Index: ${data.underlying}, spot ${data.spot}. Decision: ${data.decision} (score ${data.score} of ±100).`,
      `Technical ${data.technical}: ${data.reasons?.technical.join('; ')}.`,
      `Options ${data.options ?? 'n/a'}: ${data.reasons?.options.join('; ')}.`,
      `News ${data.news ?? 'n/a'}: ${(data.headlines ?? []).slice(0, 5).map((row) => row.title).join(' | ')}.`,
      'In at most two short sentences (under 280 characters), explain why for an Indian options trader. Plain text, no advice disclaimers.',
    ].join('\n');
    try {
      return ((await this.llm.generateText(prompt)) ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
    } catch {
      return '';
    }
  }

  async setting(ownerId: string): Promise<FusionSettingView> {
    const row = await this.settings.findOne({ ownerId }).lean().exec();
    return {
      enabled: row?.enabled ?? false,
      underlyings: row?.underlyings ?? [...DEFAULT_FUSION_INDICES],
      telegramChatId: row?.telegramChatId ?? '',
      aiExplain: row?.aiExplain ?? true,
      alertUntil: row?.alertUntil ?? DEFAULT_ALERT_UNTIL,
      slTrail: row?.slTrail ?? false,
      lastError: row?.lastError ?? '',
    };
  }

  async saveSetting(ownerId: string, change: Partial<Omit<FusionSettingView, 'lastError'>>, staff?: boolean): Promise<FusionSettingView> {
    if (change.telegramChatId?.trim()) await this.rules?.assertChat(ownerId, change.telegramChatId, (await this.setting(ownerId)).telegramChatId);
    const update: Record<string, unknown> = { ...change, ...(staff === undefined ? {} : { staff }) };
    if (change.underlyings) update.underlyings = UNDERLYINGS.filter((underlying) => change.underlyings!.includes(underlying));
    if (change.telegramChatId !== undefined) update.telegramChatId = change.telegramChatId.trim();
    await this.settings.updateOne({ ownerId }, { $set: { ...update, lastError: '' } }, { upsert: true }).exec();
    return this.setting(ownerId);
  }

  /** The dashboard: the newest scan of each index, today's score line and today's alerts. */
  async overview(ownerId: string, now = Math.floor(Date.now() / 1000), staff?: boolean) {
    if (staff !== undefined) await this.settings.updateOne({ ownerId, staff: { $ne: staff } }, { $set: { staff } }).exec();
    const day = istClock(now).day;
    const latest = await Promise.all(UNDERLYINGS.map((underlying) =>
      this.snapshots.findOne({ underlying }).sort({ at: -1 }).lean().exec()));
    const today = await this.snapshots.find({ tradingDay: day, source: 'SCAN' })
      .select({ underlying: 1, at: 1, score: 1, decision: 1 }).sort({ at: 1 }).lean().exec();
    const alerts = await this.snapshots.find({ alerted: true }).sort({ at: -1 }).limit(30).lean().exec();
    const setting = await this.setting(ownerId);
    const mine = (trade: IndiaFusionTrade) => seesTrade(trade, ownerId, setting.slTrail);
    const open = (await this.trades.find({ status: 'OPEN' }).sort({ entryAt: -1 }).lean().exec()).filter(mine);
    const closed = (await this.trades.find({ status: 'CLOSED' }).sort({ entryAt: -1 }).limit(1000).lean().exec()).filter(mine).slice(0, 500);
    const monthAgo = istClock(now - 30 * 86_400).day;
    return {
      setting,
      aiAvailable: Boolean(this.llm?.enabled),
      dataAvailable: this.upstox.configured(),
      marketOpen: isSessionOpen(now),
      latest: latest.filter((row) => row !== null).map(view),
      timeline: Object.fromEntries(UNDERLYINGS.map((underlying) => [
        underlying, today.filter((row) => row.underlying === underlying).map((row) => ({ at: row.at, score: row.score, decision: row.decision })),
      ])),
      alerts: alerts.map(view),
      paper: {
        open: open.map(tradeView),
        recent: closed.slice(0, 50).map(tradeView),
        stats: {
          today: fusionStats(closed.filter((trade) => trade.tradingDay === day)),
          month: fusionStats(closed.filter((trade) => trade.tradingDay >= monthAgo)),
          all: fusionStats(closed),
        },
      },
    };
  }

  /** Scores all indices now for the dashboard. Saved, but never sent. */
  async refresh(ownerId: string, now = Math.floor(Date.now() / 1000)) {
    if (!this.upstox.configured()) throw new Error('UPSTOX_ANALYTICS_TOKEN is not set.');
    for (const underlying of UNDERLYINGS) {
      try {
        const data = await this.analyze(underlying, now);
        await this.snapshots.create({ ...data, source: 'MANUAL', alerted: false });
      } catch (error) {
        this.logger.warn(`Fusion refresh ${underlying}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return this.overview(ownerId, now);
  }
}

/** Is this paper trade in the owner's report: an index of theirs, by their SL trail setting. */
const ownTrade = (owner: Pick<IndiaFusionSetting, 'ownerId' | 'underlyings' | 'slTrail'>, trade: IndiaFusionTrade) =>
  owner.underlyings.includes(trade.underlying) && seesTrade(trade, owner.ownerId, Boolean(owner.slTrail));

const round1 = (value: number) => Math.round(value * 10) / 10;

function view(row: IndiaFusionSnapshot & { _id?: unknown; createdAt?: Date }) {
  const { _id, ...rest } = row as IndiaFusionSnapshot & { _id?: unknown; __v?: number };
  delete (rest as { __v?: number }).__v;
  return { id: String(_id ?? ''), ...rest };
}

/** A paper trade for the dashboard, without the Telegram message ids and the owners; an open one has its result so far. */
function tradeView(row: IndiaFusionTrade & { _id?: unknown }) {
  const { _id, messages, owners, ...rest } = row as IndiaFusionTrade & { _id?: unknown; __v?: number };
  void messages;
  void owners;
  delete (rest as { __v?: number }).__v;
  const live = rest.status === 'OPEN' && rest.lastPrice !== undefined
    ? { livePoints: Math.round((rest.lastPrice - rest.premiumEntry) * 100) / 100, livePnl: Math.round((rest.lastPrice - rest.premiumEntry) * rest.lotSize) }
    : {};
  return { id: String(_id ?? ''), ...rest, ...live };
}

