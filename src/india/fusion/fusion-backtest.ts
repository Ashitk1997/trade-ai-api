import { nearestExpiry, optionPremium, volatilityFromVix } from '../backtest/premium';
import { groupMinutes } from '../backtest/simulate';
import { LOOKBACK_DAYS, STRIKE_STEP, Underlying } from '../broker/broker.types';
import { istClock, SQUARE_OFF } from '../market/session';
import type { Bar } from '../strategy/strategy.types';
import { atr, combine, FusionDecision, indexLevels, technicalScore } from './fusion-scores';
import { fusionResult, fusionStats, FusionTradeStats } from './fusion-trades';
import type { AlertUntil, FusionExitReason } from './fusion.schema';
import { shouldAlert } from './fusion-rules';

/**
 * The India Fusion AI backtest: the live rules (alerts and paper trades) replayed on past one-minute index candles.
 * Only the technical part can be scored: past option chains and news are not available, so it is the whole score.
 */

export interface FusionBacktestTrade {
  underlying: Underlying;
  tradingDay: string;
  optionType: 'CE' | 'PE';
  strike: number;
  expiry: string;
  expiryDay: boolean;
  /** The score that made the alert. */
  score: number;
  entryAt: number;
  spotEntry: number;
  spotStop: number;
  spotTarget1: number;
  spotTarget2: number;
  /** Index points from the entry to the stop loss. */
  risk: number;
  target1At?: number;
  exitAt: number;
  spotExit: number;
  /** BREAKEVEN: only with the SL trail, sold at the entry after TP1. */
  exitReason: FusionExitReason | 'BREAKEVEN';
  /** Index points in the direction of the trade, and the same in R (risk units). */
  spotPoints: number;
  r: number;
  /** Calculated option prices (index, India VIX, days to expiry): no past option prices are available. */
  premiumEntry: number;
  premiumExit: number;
  /** The best calculated price while the trade was open. */
  premiumHigh: number;
  lotSize: number;
  /** Option points, rupees of one lot, charges and the net, as the paper trades count them. */
  points: number;
  pnl: number;
  charges: number;
  netPnl: number;
}

export interface FusionBacktestInput {
  underlying: Underlying;
  /** One-minute candles, oldest first, with LOOKBACK_DAYS before `from`. */
  minutes: Bar[];
  from: string;
  to: string;
  alertUntil: AlertUntil;
  lotSize: number;
  /** India VIX at a time. */
  vixAt: (time: number) => number;
  /** SL trail: at TP1 the stop loss moves to the entry. Every trade is 1 lot, which cannot be halved, so nothing is sold there. */
  slTrail?: boolean;
}

const at = (hour: number, minute: number) => (hour * 60 + minute) * 60;
/** The live scan runs this long after a 5-minute candle closes. */
const SCAN_DELAY_S = 20;
const FIRST_SCAN = at(9, 20);
const LAST_SCAN = at(15, 25);
const round1 = (value: number) => Math.round(value * 10) / 10;
const round2 = (value: number) => Math.round(value * 100) / 100;

/** The closed candles of a timeframe in a window, found by moving two pointers forward. */
class Window {
  private start = 0;
  private end = 0;
  constructor(private readonly bars: Bar[], private readonly size: number) {}
  upTo(close: number, since: number): Bar[] {
    while (this.end < this.bars.length && this.bars[this.end].time + this.size <= close) this.end += 1;
    while (this.start < this.end && this.bars[this.start].time < since) this.start += 1;
    return this.bars.slice(this.start, this.end);
  }
}

interface Open {
  trade: Omit<FusionBacktestTrade, 'exitAt' | 'spotExit' | 'exitReason' | 'spotPoints' | 'r' | 'premiumExit' | 'points' | 'pnl' | 'charges' | 'netPnl'>;
  best: number;
  bestAt: number;
}

export function simulateFusion(input: FusionBacktestInput): FusionBacktestTrade[] {
  const { underlying, minutes, lotSize, vixAt } = input;
  if (!minutes.length) return [];
  const tradingDays = new Set(minutes.map((bar) => istClock(bar.time).day));
  const w5 = new Window(groupMinutes(minutes, 5), 300);
  const w15 = new Window(groupMinutes(minutes, 15), 900);
  const w60 = new Window(groupMinutes(minutes, 60), 3600);
  const byDay = new Map<string, Bar[]>();
  for (const bar of minutes) {
    const { day } = istClock(bar.time);
    if (day < input.from || day > input.to) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day)!.push(bar);
  }
  const out: FusionBacktestTrade[] = [];
  const premium = (open: Open['trade'], spot: number, time: number) => round1(Math.max(0.05, optionPremium(
    { type: open.optionType, strike: open.strike, expiry: open.expiry, time }, spot, volatilityFromVix(underlying, vixAt(time)),
  )));

  const close = (open: Open, spot: number, time: number, reason: FusionBacktestTrade['exitReason']) => {
    const sign = open.trade.optionType === 'CE' ? 1 : -1;
    const premiumExit = premium(open.trade, spot, time);
    const spotPoints = round2(sign * (spot - open.trade.spotEntry));
    const premiumHigh = Math.max(open.trade.premiumEntry, premiumExit, premium(open.trade, open.best, open.bestAt));
    out.push({
      ...open.trade, premiumHigh, exitAt: time, spotExit: round2(spot), exitReason: reason, spotPoints,
      r: round2(spotPoints / open.trade.risk), premiumExit, ...fusionResult(underlying, open.trade.lotSize, open.trade.premiumEntry, premiumExit),
    });
  };

  for (const day of [...byDay.keys()].sort()) {
    const bars = byDay.get(day)!;
    const { midnight } = istClock(bars[0].time);
    const since = midnight - LOOKBACK_DAYS * 86_400;
    const expiry = nearestExpiry(underlying, day, tradingDays);
    const expiryDay = expiry === day;
    let previous: FusionDecision | undefined;
    let lastAlertAt: number | undefined;
    let open: Open | undefined;

    for (const bar of bars) {
      const seconds = bar.time - midnight;
      // The scan of the 5-minute candle that has just closed, before this minute is followed (live: follow, then scan).
      if (seconds >= FIRST_SCAN && seconds <= LAST_SCAN && seconds % 300 === 0) {
        const scanClose = bar.time;
        const f5 = w5.upTo(scanClose, since);
        if (f5.length && istClock(f5[f5.length - 1].time).day === day) {
          const technical = technicalScore(f5, w15.upTo(scanClose, since), w60.upTo(scanClose, since));
          const combined = combine({ technical: technical.score }, expiryDay);
          const now = scanClose + SCAN_DELAY_S;
          const side = combined.decision === 'BUY_CE' ? 'CE' : 'PE';
          const alert = shouldAlert({ decision: combined.decision, expiryDay }, previous, lastAlertAt, now, input.alertUntil)
            && open?.trade.optionType !== side;
          previous = combined.decision;
          if (alert) {
            const spot = f5[f5.length - 1].close;
            if (open) {
              close(open, spot, now, 'REVERSED');
              open = undefined;
            }
            lastAlertAt = now;
            const levels = indexLevels(underlying, combined.decision, spot, atr(f5.slice(-40)))!;
            const step = STRIKE_STEP[underlying];
            const trade: Open['trade'] = {
              underlying, tradingDay: day, optionType: side, strike: Math.round(spot / step) * step, expiry, expiryDay,
              score: combined.score, entryAt: now, spotEntry: levels.entry, spotStop: levels.stop, spotTarget1: levels.target1,
              spotTarget2: levels.target2, risk: levels.risk, premiumEntry: 0, premiumHigh: 0, lotSize,
            };
            trade.premiumEntry = premium(trade, spot, now);
            open = { trade, best: spot, bestAt: now };
          }
        }
      }
      if (!open) continue;
      // 15:15 closes every trade; the stop loss counts before TP2 when both are in one minute.
      if (seconds >= SQUARE_OFF) {
        close(open, bar.open, bar.time, 'SQUARE_OFF');
        open = undefined;
        continue;
      }
      const call = open.trade.optionType === 'CE';
      const favourable = call ? bar.high : bar.low;
      if (call ? favourable > open.best : favourable < open.best) {
        open.best = favourable;
        open.bestAt = bar.time;
      }
      const moved = Boolean(input.slTrail) && open.trade.target1At !== undefined;
      const stop = moved ? open.trade.spotEntry : open.trade.spotStop;
      if (call ? bar.low <= stop : bar.high >= stop) {
        close(open, stop, bar.time, moved ? 'BREAKEVEN' : 'STOP_LOSS');
        open = undefined;
        continue;
      }
      if (open.trade.target1At === undefined && (call ? bar.high >= open.trade.spotTarget1 : bar.low <= open.trade.spotTarget1)) {
        open.trade.target1At = bar.time;
        // Back at the entry in the same minute counts too, but not in the minute of the entry: the index was there anyway.
        const { spotEntry } = open.trade;
        if (input.slTrail && bar.time > open.trade.entryAt && (call ? bar.low <= spotEntry : bar.high >= spotEntry)) {
          close(open, spotEntry, bar.time, 'BREAKEVEN');
          open = undefined;
          continue;
        }
      }
      if (call ? bar.high >= open.trade.spotTarget2 : bar.low <= open.trade.spotTarget2) {
        close(open, open.trade.spotTarget2, bar.time, 'TARGET');
        open = undefined;
      }
    }
    // A short day (no 15:15 candle): closed at its last price.
    if (open) {
      const last = bars[bars.length - 1];
      close(open, last.close, last.time + 60, 'SQUARE_OFF');
    }
  }
  return out;
}

export interface FusionBacktestSummary extends FusionTradeStats {
  profitFactor: number | null;
  maxDrawdown: number;
  /** Average result in R (risk units) of the index move. */
  avgR: number;
  target1Hits: number;
  reversed: number;
  squareOff: number;
  charges: number;
}

export interface FusionBacktestGroup { name: string; stats: FusionBacktestSummary }
export interface FusionBacktestMonth { month: string; trades: number; netPnl: number }

export function fusionBacktestSummary(trades: FusionBacktestTrade[]): FusionBacktestSummary {
  const stats = fusionStats(trades);
  const won = trades.filter((trade) => trade.netPnl > 0).reduce((sum, trade) => sum + trade.netPnl, 0);
  const lost = -trades.filter((trade) => trade.netPnl < 0).reduce((sum, trade) => sum + trade.netPnl, 0);
  let running = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const trade of [...trades].sort((a, b) => a.exitAt - b.exitAt)) {
    running += trade.netPnl;
    peak = Math.max(peak, running);
    maxDrawdown = Math.max(maxDrawdown, peak - running);
  }
  return {
    ...stats,
    profitFactor: lost > 0 ? round2(won / lost) : null,
    maxDrawdown: round2(maxDrawdown),
    avgR: trades.length ? round2(trades.reduce((sum, trade) => sum + trade.r, 0) / trades.length) : 0,
    target1Hits: trades.filter((trade) => trade.target1At !== undefined).length,
    reversed: trades.filter((trade) => trade.exitReason === 'REVERSED').length,
    squareOff: trades.filter((trade) => trade.exitReason === 'SQUARE_OFF').length,
    charges: round2(trades.reduce((sum, trade) => sum + trade.charges, 0)),
  };
}

/** Totals, by index, by alert hour (IST) and by month. */
export function fusionBacktestReport(trades: FusionBacktestTrade[]) {
  const group = (key: (trade: FusionBacktestTrade) => string): FusionBacktestGroup[] => {
    const map = new Map<string, FusionBacktestTrade[]>();
    for (const trade of trades) map.set(key(trade), [...(map.get(key(trade)) ?? []), trade]);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, list]) => ({ name, stats: fusionBacktestSummary(list) }));
  };
  const hour = (trade: FusionBacktestTrade) => {
    const h = Math.floor(istClock(trade.entryAt).seconds / 3600);
    return `${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00`;
  };
  const months = new Map<string, FusionBacktestMonth>();
  for (const trade of [...trades].sort((a, b) => a.exitAt - b.exitAt)) {
    const month = istClock(trade.exitAt).day.slice(0, 7);
    const row = months.get(month) ?? { month, trades: 0, netPnl: 0 };
    months.set(month, { month, trades: row.trades + 1, netPnl: round2(row.netPnl + trade.netPnl) });
  }
  return {
    summary: fusionBacktestSummary(trades),
    byIndex: group((trade) => trade.underlying),
    byHour: group(hour),
    months: [...months.values()],
  };
}
