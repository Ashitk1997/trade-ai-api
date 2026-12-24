import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LlmService } from '../../fusion-agent/llm/llm.service';
import { AlertChannel } from '../alerts/alert.schemas';
import { premiumPlan } from '../alerts/alert-premium';
import { AlertSender } from '../alerts/alert-sender.service';
import { OptionChain, UpstoxIndex } from '../backtest/upstox-index';
import { UNDERLYINGS, Underlying } from '../broker/broker.types';
import { INDIA_CONNECTION } from '../india-database.module';
import { isSessionOpen, istClock, lastClosedBarStart } from '../market/session';
import { fusionAlertText } from './fusion-messages';
import {
  atr, combine, indexLevels, newsScore, NewsPart, optionScore, OptionPart, technicalScore,
} from './fusion-scores';
import {
  AlertUntil, DEFAULT_ALERT_UNTIL, DEFAULT_FUSION_INDICES, IndiaFusionSetting, IndiaFusionSnapshot,
} from './fusion.schema';
import { indiaHeadlines } from './india-news';

const at = (hour: number, minute: number) => (hour * 60 + minute) * 60;
/** Scans wait this long after a 5-minute candle closes, so Upstox has its last minute. */
const SCAN_DELAY_S = 20;
/** Seconds after IST midnight of an "HH:MM" alert end (see ALERT_UNTIL_OPTIONS). */
export const untilSeconds = (until: string) => {
  const [hour, minute] = until.split(':').map(Number);
  return at(hour, minute);
};
/** The first 15 minutes make the opening range; no alert before it is there. */
const ALERT_FROM = at(9, 30);
/** Two alerts of one index are at least this far apart. */
const ALERT_GAP_S = 15 * 60;

export type FusionSnapshotData = Omit<IndiaFusionSnapshot, 'alerted' | 'source'>;

export interface FusionSettingView {
  enabled: boolean;
  underlyings: string[];
  telegramChatId: string;
  aiExplain: boolean;
  /** No new alert from this IST time: 13:00, 15:15 or 15:30. */
  alertUntil: AlertUntil;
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
  /** Where headlines come from; tests replace it. */
  headlines: (nowMs: number) => Promise<Array<{ title: string; source: string; url?: string; publishedAt?: string }>> = indiaHeadlines;

  constructor(
    @InjectModel(IndiaFusionSetting.name, INDIA_CONNECTION) private readonly settings: Model<IndiaFusionSetting>,
    @InjectModel(IndiaFusionSnapshot.name, INDIA_CONNECTION) private readonly snapshots: Model<IndiaFusionSnapshot>,
    @InjectModel(AlertChannel.name, INDIA_CONNECTION) private readonly channels: Model<AlertChannel>,
    private readonly upstox: UpstoxIndex,
    private readonly sender: AlertSender,
    @Optional() private readonly llm?: LlmService,
  ) {}

  /** Called every second by the India worker; scans once per finished 5-minute candle. */
  async tick(now = Math.floor(Date.now() / 1000)): Promise<void> {
    if (this.scanning || !isSessionOpen(now) || !this.upstox.configured()) return;
    const bar = lastClosedBarStart(now, 5);
    if (bar === null || bar === this.lastBar || now < bar + 300 + SCAN_DELAY_S) return;
    this.scanning = true;
    try {
      this.lastBar = bar;
      const owners = await this.settings.find({ enabled: true }).lean().exec();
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
    const lastAlert = await this.snapshots.findOne({ underlying, tradingDay: data.tradingDay, alerted: true }).sort({ at: -1 }).lean().exec();
    // Each owner has an alert end of their own; the others still get it.
    const seconds = istClock(now).seconds;
    const targets = owners.filter((owner) => owner.underlyings.includes(underlying)
      && seconds < untilSeconds(owner.alertUntil ?? DEFAULT_ALERT_UNTIL));
    const alert = targets.length > 0 && shouldAlert(data, previous?.decision, lastAlert?.at, now);
    if (alert && targets.some((owner) => owner.aiExplain)) data.explanation = await this.explain(data);
    const saved = await this.snapshots.create({ ...data, source: 'SCAN', alerted: false });
    if (!alert) return;
    let sent = false;
    const text = fusionAlertText(data);
    for (const owner of targets) {
      const chat = owner.telegramChatId || (await this.channels.findOne({ ownerId: owner.ownerId }).lean().exec())?.telegramChatId || '';
      const ok = chat ? await this.sender.send(chat, text) : false;
      sent ||= ok;
      await this.settings.updateOne({ ownerId: owner.ownerId }, {
        lastError: ok ? '' : chat ? 'Telegram did not take the alert.' : 'No Telegram chat: set one here or in India alerts.',
      }).exec();
    }
    if (sent) await this.snapshots.updateOne({ _id: saved._id }, { alerted: true }).exec();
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
        if (ltp && ltp > 0) {
          try {
            const premiums = premiumPlan(
              { optionType, strike: row.strike, expiry }, spot, ltp,
              { stop: levels.stop, target1: levels.target1, target: levels.target2 }, now,
            );
            Object.assign(plan, {
              premiumEntry: round1(premiums.entry), premiumStop: round1(premiums.stop),
              premiumTarget1: round1(premiums.target1), premiumTarget2: round1(premiums.target),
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
      lastError: row?.lastError ?? '',
    };
  }

  async saveSetting(ownerId: string, change: Partial<Omit<FusionSettingView, 'lastError'>>): Promise<FusionSettingView> {
    const update: Record<string, unknown> = { ...change };
    if (change.underlyings) update.underlyings = UNDERLYINGS.filter((underlying) => change.underlyings!.includes(underlying));
    if (change.telegramChatId !== undefined) update.telegramChatId = change.telegramChatId.trim();
    await this.settings.updateOne({ ownerId }, { $set: { ...update, lastError: '' } }, { upsert: true }).exec();
    return this.setting(ownerId);
  }

  /** The dashboard: the newest scan of each index, today's score line and today's alerts. */
  async overview(ownerId: string, now = Math.floor(Date.now() / 1000)) {
    const day = istClock(now).day;
    const latest = await Promise.all(UNDERLYINGS.map((underlying) =>
      this.snapshots.findOne({ underlying }).sort({ at: -1 }).lean().exec()));
    const today = await this.snapshots.find({ tradingDay: day, source: 'SCAN' })
      .select({ underlying: 1, at: 1, score: 1, decision: 1 }).sort({ at: 1 }).lean().exec();
    const alerts = await this.snapshots.find({ alerted: true }).sort({ at: -1 }).limit(30).lean().exec();
    return {
      setting: await this.setting(ownerId),
      aiAvailable: Boolean(this.llm?.enabled),
      dataAvailable: this.upstox.configured(),
      marketOpen: isSessionOpen(now),
      latest: latest.filter((row) => row !== null).map(view),
      timeline: Object.fromEntries(UNDERLYINGS.map((underlying) => [
        underlying, today.filter((row) => row.underlying === underlying).map((row) => ({ at: row.at, score: row.score, decision: row.decision })),
      ])),
      alerts: alerts.map(view),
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

const round1 = (value: number) => Math.round(value * 10) / 10;

function view(row: IndiaFusionSnapshot & { _id?: unknown; createdAt?: Date }) {
  const { _id, ...rest } = row as IndiaFusionSnapshot & { _id?: unknown; __v?: number };
  delete (rest as { __v?: number }).__v;
  return { id: String(_id ?? ''), ...rest };
}

/**
 * A scan is sent when it is a BUY CE / BUY PE that the previous scan of the index was not, inside alert hours
 * (09:30 to `until`, the owner's alert end), and the index's last alert is at least 15 minutes old.
 */
export function shouldAlert(
  data: Pick<FusionSnapshotData, 'decision' | 'expiryDay'>, previousDecision: string | undefined, lastAlertAt: number | undefined, now: number,
  until: AlertUntil = '15:30',
): boolean {
  if (data.decision === 'WAIT' || data.decision === previousDecision) return false;
  const seconds = istClock(now).seconds;
  if (seconds < ALERT_FROM || seconds >= untilSeconds(until)) return false;
  return lastAlertAt === undefined || now - lastAlertAt >= ALERT_GAP_S;
}
