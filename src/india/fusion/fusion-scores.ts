import type { Underlying } from '../broker/broker.types';
import type { OptionChain } from '../backtest/upstox-index';
import { istClock } from '../market/session';
import type { Bar } from '../strategy/strategy.types';

/**
 * India Fusion: one score from -100 (strong sell) to +100 (strong buy) per index, made of a technical score (index
 * candles), an option-chain score (PCR and open interest) and a news score (Indian market headlines). Pure functions,
 * so the scan, the tests and the dashboard all see the same numbers.
 */

export type FusionDecision = 'BUY_CE' | 'BUY_PE' | 'WAIT';

export interface ScorePart {
  score: number;
  reasons: string[];
}

export interface OptionPart extends ScorePart {
  pcr: number;
  /** Strike with the most put open interest near the money: where put writers defend. */
  support?: number;
  /** Strike with the most call open interest near the money. */
  resistance?: number;
  atmStrike: number;
}

export interface NewsHeadline {
  title: string;
  source: string;
  url?: string;
  publishedAt?: string;
  /** +1 bullish words, -1 bearish words, 0 neither or both. */
  tone: number;
}

export interface NewsPart extends ScorePart {
  headlines: NewsHeadline[];
}

export const WEIGHTS = { technical: 0.6, options: 0.25, news: 0.15 } as const;
/** The final score a BUY CE / BUY PE needs, and the technical score that must agree with it. */
export const DECIDE_AT = 35;
export const EXPIRY_DECIDE_AT = 45;
export const TECHNICAL_AGREE_AT = 25;

/** Stop loss in index points: 1.5 x ATR of the 5-minute candles, kept between these. */
export const RISK_POINTS: Record<Underlying, { min: number; max: number }> = {
  NIFTY: { min: 15, max: 60 },
  BANKNIFTY: { min: 40, max: 150 },
  SENSEX: { min: 50, max: 200 },
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function ema(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i += 1) out.push(values[i] * k + out[i - 1] * (1 - k));
  return out;
}

/** Wilder RSI of the last close; 50 without enough candles. */
export function rsi(closes: number[], period = 14): number {
  if (closes.length <= period) return 50;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const change = closes[i] - closes[i - 1];
    if (change > 0) gain += change;
    else loss -= change;
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < closes.length; i += 1) {
    const change = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

/** Wilder ATR of the last candle; 0 without candles. */
export function atr(bars: Bar[], period = 14): number {
  if (bars.length < 2) return 0;
  const ranges = bars.slice(1).map((bar, i) => {
    const close = bars[i].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - close), Math.abs(bar.low - close));
  });
  let value = ranges.slice(0, period).reduce((sum, range) => sum + range, 0) / Math.min(period, ranges.length);
  for (let i = period; i < ranges.length; i += 1) value = (value * (period - 1) + ranges[i]) / period;
  return value;
}

const last = <T>(values: T[]) => values[values.length - 1];
const dayOf = (bar: Bar) => istClock(bar.time).day;

/**
 * Technical score from finished index candles (5, 15 and 60 minutes, oldest first, a few days back):
 * 1h trend 20, 15m trend 20, 5m EMA 9/21 15, 5m RSI 15, opening range 15, today's average price 10, previous day
 * high/low 10.
 */
export function technicalScore(bars5: Bar[], bars15: Bar[], bars60: Bar[]): ScorePart {
  const reasons: string[] = [];
  let score = 0;
  const spot = last(bars5)?.close;
  if (spot === undefined) return { score: 0, reasons: ['No 5-minute candles yet.'] };

  const closes60 = bars60.map((bar) => bar.close);
  if (closes60.length >= 5) {
    const line = ema(closes60, 20);
    const rising = last(line) > line[line.length - 4];
    const above = last(closes60) > last(line);
    if (above && rising) { score += 20; reasons.push('1h trend up (above a rising EMA 20)'); }
    else if (!above && !rising) { score -= 20; reasons.push('1h trend down (below a falling EMA 20)'); }
    else { score += above ? 8 : -8; reasons.push(`1h mixed, price ${above ? 'above' : 'below'} EMA 20`); }
  }

  const closes15 = bars15.map((bar) => bar.close);
  if (closes15.length >= 10) {
    const fast = last(ema(closes15, 20));
    const slow = last(ema(closes15, 50));
    const price = last(closes15);
    if (fast > slow && price > fast) { score += 20; reasons.push('15m uptrend (price > EMA 20 > EMA 50)'); }
    else if (fast < slow && price < fast) { score -= 20; reasons.push('15m downtrend (price < EMA 20 < EMA 50)'); }
    else { score += fast > slow ? 8 : -8; reasons.push(`15m EMA 20 ${fast > slow ? 'above' : 'below'} EMA 50, price between`); }
  }

  const closes5 = bars5.map((bar) => bar.close);
  if (closes5.length >= 21) {
    const fast = last(ema(closes5, 9));
    const slow = last(ema(closes5, 21));
    score += fast > slow ? 15 : -15;
    reasons.push(`5m EMA 9 ${fast > slow ? 'above' : 'below'} EMA 21`);
  }

  const strength = rsi(closes5);
  const rsiPoints = strength >= 75 ? 5 : strength >= 60 ? 15 : strength >= 55 ? 8 : strength > 45 ? 0
    : strength > 40 ? -8 : strength > 25 ? -15 : -5;
  score += rsiPoints;
  const rsiNote = strength >= 75 ? ' overbought' : strength <= 25 ? ' oversold' : '';
  reasons.push(`5m RSI ${strength.toFixed(0)}${rsiNote}`);

  const today = dayOf(last(bars5));
  const todayBars = bars5.filter((bar) => dayOf(bar) === today);
  if (todayBars.length > 3) {
    const opening = todayBars.slice(0, 3);
    const high = Math.max(...opening.map((bar) => bar.high));
    const low = Math.min(...opening.map((bar) => bar.low));
    if (spot > high) { score += 15; reasons.push(`Above the opening range high ${high.toFixed(0)}`); }
    else if (spot < low) { score -= 15; reasons.push(`Below the opening range low ${low.toFixed(0)}`); }
    else reasons.push('Inside the opening range');
  }
  if (todayBars.length) {
    const average = todayBars.reduce((sum, bar) => sum + (bar.high + bar.low + bar.close) / 3, 0) / todayBars.length;
    score += spot > average ? 10 : -10;
    reasons.push(`${spot > average ? 'Above' : 'Below'} today's average price ${average.toFixed(0)}`);
  }

  const before = bars5.filter((bar) => dayOf(bar) < today);
  if (before.length) {
    const previous = dayOf(last(before));
    const day = before.filter((bar) => dayOf(bar) === previous);
    const high = Math.max(...day.map((bar) => bar.high));
    const low = Math.min(...day.map((bar) => bar.low));
    if (spot > high) { score += 10; reasons.push(`Above the previous day high ${high.toFixed(0)}`); }
    else if (spot < low) { score -= 10; reasons.push(`Below the previous day low ${low.toFixed(0)}`); }
  }

  return { score: Math.round(clamp(score, -100, 100)), reasons };
}

/** Strikes on each side of the money that count for open interest build-up, support and resistance. */
const NEAR_STRIKES = 8;

/**
 * Option chain score: put/call ratio of open interest (up to 40), which side added open interest since yesterday near
 * the money (up to 40), and the index past the biggest call or put wall (20).
 */
export function optionScore(chain: OptionChain, spot: number): OptionPart | null {
  const rows = chain.rows.filter((row) => row.call || row.put);
  if (!rows.length || !(spot > 0)) return null;
  const reasons: string[] = [];
  const atmIndex = rows.reduce((best, row, i) => (Math.abs(row.strike - spot) < Math.abs(rows[best].strike - spot) ? i : best), 0);
  const near = rows.slice(Math.max(0, atmIndex - NEAR_STRIKES), atmIndex + NEAR_STRIKES + 1);

  const putOi = rows.reduce((sum, row) => sum + (row.put?.oi ?? 0), 0);
  const callOi = rows.reduce((sum, row) => sum + (row.call?.oi ?? 0), 0);
  if (!callOi || !putOi) return null;
  const pcr = putOi / callOi;
  let score = clamp((pcr - 1) * 100, -40, 40);
  reasons.push(`PCR ${pcr.toFixed(2)} (${pcr >= 1.1 ? 'put writers in charge' : pcr <= 0.9 ? 'call writers in charge' : 'balanced'})`);

  const putAdded = near.reduce((sum, row) => sum + (row.put ? row.put.oi - row.put.prevOi : 0), 0);
  const callAdded = near.reduce((sum, row) => sum + (row.call ? row.call.oi - row.call.prevOi : 0), 0);
  const moved = Math.abs(putAdded) + Math.abs(callAdded);
  if (moved > 0) {
    const build = ((putAdded - callAdded) / moved) * 40;
    score += build;
    if (Math.abs(build) >= 8) reasons.push(build > 0 ? 'Put writing near the money (support building)' : 'Call writing near the money (resistance building)');
  }

  // Support: the biggest put open interest at or below the index; resistance: the biggest call open interest above it.
  const below = near.filter((row) => row.strike <= spot);
  const above = near.filter((row) => row.strike > spot);
  const wall = (rows: typeof near, oi: (row: (typeof near)[number]) => number) =>
    rows.length ? rows.reduce((best, row) => (oi(row) > oi(best) ? row : best), rows[0]) : undefined;
  const supportRow = wall(below, (row) => row.put?.oi ?? 0);
  const resistanceRow = wall(above, (row) => row.call?.oi ?? 0);
  const support = supportRow?.strike;
  const resistance = resistanceRow?.strike;
  const putWall = supportRow?.put?.oi ?? 0;
  const callWall = resistanceRow?.call?.oi ?? 0;
  if (putWall > callWall * 1.5) { score += 20; reasons.push(`Put wall ${support} stronger than call wall ${resistance ?? '—'}`); }
  else if (callWall > putWall * 1.5) { score -= 20; reasons.push(`Call wall ${resistance} stronger than put wall ${support ?? '—'}`); }
  else reasons.push(`Support ${support ?? '—'} / resistance ${resistance ?? '—'}`);

  return { score: Math.round(clamp(score, -100, 100)), reasons, pcr: Math.round(pcr * 100) / 100, support, resistance, atmStrike: rows[atmIndex].strike };
}

const MARKET_WORDS = /\b(nifty|sensex|dalal street|stock market|markets?|equities|equity|fii|fiis|fpi|fpis|rbi|rupee|crude|indices|index|benchmark|d-street)\b/i;
const BANK_WORDS = /\b(bank nifty|banknifty|banks?|banking|lenders?|psu banks?|private banks?|rbi|hdfc bank|icici bank|sbi|axis bank|kotak)\b/i;
const BULL_WORDS = /\b(rall(y|ies|ied)|surg(e|es|ed)|gain(s|ed)?|jump(s|ed)?|ris(e|es|ing)|rose|record high|all-time high|upbeat|rebound(s|ed)?|soar(s|ed)?|climb(s|ed)?|advance(s|d)?|bull(s|ish)?|recover(s|y|ed)?|higher|buying|inflows?|rate cut)\b/i;
const BEAR_WORDS = /\b(fall(s|ing)?|fell|drop(s|ped)?|slump(s|ed)?|crash(es|ed)?|declin(e|es|ed)|plung(e|es|ed)|sell-?off|weak(er|ness)?|loss(es)?|tumbl(e|es|ed)|slid(e|es)?|bear(s|ish)?|lower|selling|outflows?|fears?|slips?|slipped|sink(s)?|sank|rate hike|tank(s|ed)?)\b/i;

/** Tone of one headline: +1 bullish, -1 bearish, 0 neither or both. */
export function headlineTone(title: string): number {
  const bull = BULL_WORDS.test(title);
  const bear = BEAR_WORDS.test(title);
  return bull === bear ? 0 : bull ? 1 : -1;
}

/** Market-wide headlines only (single stocks and IPOs are noise for an index); BANKNIFTY also reads bank news. */
export function relevantHeadline(title: string, underlying: Underlying): boolean {
  return MARKET_WORDS.test(title) || (underlying === 'BANKNIFTY' && BANK_WORDS.test(title));
}

/** News score from headline tones; few headlines give a small score. */
export function newsScore(rows: Array<Omit<NewsHeadline, 'tone'>>, underlying: Underlying): NewsPart | null {
  const headlines = rows.filter((row) => relevantHeadline(row.title, underlying)).map((row) => ({ ...row, tone: headlineTone(row.title) }));
  if (!headlines.length) return null;
  const bull = headlines.filter((row) => row.tone > 0).length;
  const bear = headlines.filter((row) => row.tone < 0).length;
  const toned = bull + bear;
  const score = toned ? ((bull - bear) / toned) * 100 * Math.min(1, toned / 6) : 0;
  return {
    score: Math.round(score),
    reasons: [`${headlines.length} market headlines: ${bull} positive, ${bear} negative`],
    headlines: headlines.slice(0, 8),
  };
}

export interface Combined {
  score: number;
  decision: FusionDecision;
  confidence: number;
}

/** Weighted score of the parts that are there, and the decision. On expiry day a call needs more. */
export function combine(
  parts: { technical: number; options?: number | null; news?: number | null },
  expiryDay: boolean,
): Combined {
  let total = WEIGHTS.technical * parts.technical;
  let weight = WEIGHTS.technical;
  if (parts.options !== undefined && parts.options !== null) { total += WEIGHTS.options * parts.options; weight += WEIGHTS.options; }
  if (parts.news !== undefined && parts.news !== null) { total += WEIGHTS.news * parts.news; weight += WEIGHTS.news; }
  const score = Math.round(total / weight);
  const need = expiryDay ? EXPIRY_DECIDE_AT : DECIDE_AT;
  let decision: FusionDecision = 'WAIT';
  if (score >= need && parts.technical >= TECHNICAL_AGREE_AT) decision = 'BUY_CE';
  else if (score <= -need && parts.technical <= -TECHNICAL_AGREE_AT) decision = 'BUY_PE';
  return { score, decision, confidence: Math.min(100, Math.abs(score)) };
}

export interface IndexLevels {
  entry: number;
  stop: number;
  target1: number;
  target2: number;
  risk: number;
}

/** Index entry, stop loss (1.5 x ATR within the index's limits), TP1 at 1:1 and TP2 at 1:2. */
export function indexLevels(underlying: Underlying, decision: FusionDecision, spot: number, atr5: number): IndexLevels | null {
  if (decision === 'WAIT') return null;
  const limits = RISK_POINTS[underlying];
  const risk = Math.round(clamp(1.5 * atr5, limits.min, limits.max));
  const sign = decision === 'BUY_CE' ? 1 : -1;
  const at = (points: number) => Math.round((spot + sign * points) * 100) / 100;
  return { entry: Math.round(spot * 100) / 100, stop: at(-risk), target1: at(risk), target2: at(2 * risk), risk };
}
