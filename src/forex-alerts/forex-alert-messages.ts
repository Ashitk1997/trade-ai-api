import { formatPriceString } from '../candlestick-strategies/core/pip-calculation.util';
import { ALERT_DISCLAIMER, escapeHtml } from '../india/alerts/alert-messages';
import { findForexAlertStrategy, strategyCodeOf } from './forex-alert-strategies';
import { forexHigh, freeStepPips, messageTarget1, pipSizeOf, pipsOf } from './forex-alert-rules';
import { ForexAlertSignal } from './forex-alert.schemas';

/**
 * Forex Telegram cards (HTML), the same style as the India alerts: "#GS XAUUSD BUY 2650.50", TP1, TP2 and SL, then
 * the disclaimer. Lots are never shown.
 */
const LINE = '━━━━━━━━━━━━━━━━━━━━';
const price = (s: Pick<ForexAlertSignal, 'symbol'>, value: number) => formatPriceString(s.symbol, value);
const pipsText = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value)} pips`;
const dot = (s: ForexAlertSignal) => (s.side === 'BUY' ? '🟢' : '🔴');
export const forexTag = (s: Pick<ForexAlertSignal, 'strategyId'>) => `#${strategyCodeOf(s.strategyId)}`;
const tfText = (minutes: number) => (minutes % 1440 === 0 ? `${minutes / 1440}D` : minutes % 60 === 0 ? `${minutes / 60}H` : `${minutes}m`);
const strategyLine = (s: ForexAlertSignal) =>
  `<i>${escapeHtml(findForexAlertStrategy(s.strategyId)?.name ?? s.strategyId)} · ${tfText(s.timeframe)}</i>`;
function clock(at?: Date): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
    .format(at ?? new Date()).toUpperCase();
}
const footer = (at?: Date) => [LINE, `🕐 ${clock(at)} IST`];
const withDisclaimer = (lines: string[]) => [...lines, LINE, ALERT_DISCLAIMER].join('\n');
const levels = (s: ForexAlertSignal) => [
  `🎯 TP1   <b>${price(s, s.target1)}</b>`,
  `🎯 TP2   <b>${price(s, s.target)}</b>`,
  ...(s.target3 === undefined ? [] : [`🎯 TP3   <b>${price(s, s.target3)}</b>`]),
  '',
  `🛑 SL     <b>${price(s, s.stop)}</b>`,
];

const EXIT_TITLE: Record<string, string> = {
  TARGET: '🏆 TP2 HIT', STOP_LOSS: '🛑 SL HIT', WEEK_END: '⏰ CLOSED · WEEK END', STOPPED: '🏁 ALERT SWITCHED OFF',
};
export const FOREX_EXIT_SHORT: Record<string, string> = {
  TARGET: 'TP2', STOP_LOSS: 'SL', WEEK_END: 'Week end', STOPPED: 'Stopped',
};
const CANCEL_TEXT: Record<string, string> = {
  INVALIDATED: 'Stop loss came before the entry',
  MISSED: 'Target came before the entry',
  EXPIRED: 'Entry not reached in time',
  WEEK_END: 'The market closed for the week',
  STOPPED: 'Alert switched off',
};

export const forexText = {
  /** A setup waiting for its entry (breakout or retest). */
  setup: (s: ForexAlertSignal) => withDisclaimer([
    '<b>🌍 FOREX SIGNAL</b>',
    LINE,
    '',
    `${dot(s)} <b>${forexTag(s)}  ${s.symbol}  ${s.side}</b>`,
    `<i>${s.entryType === 'LIMIT' ? 'when it comes back to' : s.side === 'BUY' ? 'above' : 'below'}</i> <b>${price(s, s.entry)}</b>`,
    '',
    ...levels(s),
    '',
    '⏳ <i>Waiting for entry.</i>',
    '',
    strategyLine(s),
    ...footer(),
  ]),
  /** The entry: a reply to the setup card, or the only card of a market entry. */
  active: (s: ForexAlertSignal) => withDisclaimer([
    s.entryType === 'MARKET' ? '<b>🌍 FOREX SIGNAL</b>  ·  <b>✅ ACTIVE</b>' : `<b>✅ ACTIVE</b>  ·  <b>${forexTag(s)}</b>`,
    LINE,
    '',
    `${dot(s)} <b>${forexTag(s)}  ${s.symbol}  ${s.side} ${price(s, s.entry)}</b>`,
    '',
    ...levels(s),
    '',
    strategyLine(s),
    ...footer(s.entryAt),
  ]),
  target1: (s: ForexAlertSignal) => withDisclaimer([
    `<b>🎯 TP1 HIT</b>  ·  <b>${forexTag(s)}</b>`,
    LINE,
    '',
    `${dot(s)} <b>${s.symbol}  ${s.side}</b>`,
    `${price(s, s.entry)} → <b>${price(s, s.target1)}</b>   <b>${pipsText(pipsOf(s, s.target1))}</b>`,
    '',
    s.stop === s.entry
      ? `➡️ Next TP2 <b>${price(s, s.target)}</b>  ·  🛡️ SL moved to entry <b>${price(s, s.stop)}</b>`
      : `➡️ Next TP2 <b>${price(s, s.target)}</b>  ·  SL <b>${price(s, s.stop)}</b>`,
    ...footer(),
  ]),
  exit: (s: ForexAlertSignal) => {
    const pips = s.pips ?? (s.exitPrice === undefined ? undefined : pipsOf(s, s.exitPrice));
    return withDisclaimer([
      `<b>${s.exitReason === 'STOP_LOSS' && s.target1Done && s.stop === s.entry ? '🛡️ SL HIT AT ENTRY' : EXIT_TITLE[s.exitReason ?? ''] ?? '🏁 EXIT'}</b>  ·  <b>${forexTag(s)}</b>`,
      LINE,
      '',
      `${dot(s)} <b>${s.symbol}  ${s.side}</b>`,
      ...(s.exitPrice === undefined ? [] : [`${price(s, s.entry)} → <b>${price(s, s.exitPrice)}</b>`]),
      ...(pips === undefined ? [] : ['', `${pips > 0 ? '✅' : pips < 0 ? '❌' : '➖'} <b>${pipsText(pips)}</b>`]),
      ...(() => {
        const { high, highPips } = forexHigh(s);
        return high === undefined ? [] : [`🚀 HIGH <b>${price(s, high)}</b>  <b>${pipsText(highPips!)}</b>`];
      })(),
      ...footer(s.exitAt),
    ]);
  },
  cancelled: (s: ForexAlertSignal) => withDisclaimer([
    `<b>❎ SETUP CANCELLED</b>  ·  <b>${forexTag(s)}</b>`,
    LINE,
    '',
    `${dot(s)} <b>${s.symbol}  ${s.side}</b>`,
    escapeHtml(CANCEL_TEXT[s.exitReason ?? ''] ?? String(s.exitReason ?? '')),
    ...footer(s.exitAt),
  ]),
  test: () => withDisclaimer(['✅ <b>Forex Strategies</b>: Telegram alerts are connected to this chat.']),
};

const SHORT_DISCLAIMER = `⚠️ <i>${escapeHtml('Not SEBI registered · Educational only · Not investment advice')}</i>`;
const premiumLine = (link: string) => (link
  ? `🔒 SL &amp; targets in our premium group\n👉 <a href="${escapeHtml(link)}"><b>Join premium</b></a>`
  : '🔒 SL &amp; targets in our premium group');

/** Free group: the entry only (no SL or targets), then a reply for each step in profit, then the target. */
export const forexFreeText = {
  entry: (s: ForexAlertSignal, link: string) => withDisclaimer([
    '<b>🌍 FOREX SIGNAL</b>',
    LINE,
    '',
    `${dot(s)} <b>${forexTag(s)}  ${s.symbol}  ${s.side} ${price(s, s.entry)}</b>`,
    '',
    premiumLine(link),
    ...footer(s.entryAt),
  ]),
  rise: (s: ForexAlertSignal, level: number) => [
    `🚀 <b>${price(s, level)} ++</b>  ·  <b>${forexTag(s)}</b>`,
    `${s.symbol}  <i>${price(s, s.entry)} → ${price(s, level)}</i>  <b>${pipsText(pipsOf(s, level))}</b>`,
    SHORT_DISCLAIMER,
  ].join('\n'),
  target: (s: ForexAlertSignal, level: number, link: string) => withDisclaimer([
    `<b>🎯 TARGET DONE ${price(s, level)}</b>  ·  <b>${forexTag(s)}</b>`,
    LINE,
    '',
    `${dot(s)} <b>${s.symbol}  ${s.side}</b>`,
    `${price(s, s.entry)} → <b>${price(s, level)}</b>   ✅ <b>${pipsText(pipsOf(s, level))}</b>`,
    '',
    premiumLine(link),
    ...footer(),
  ]),
};

const SAMPLE_MARK = '🧪 <i>SAMPLE: a test of the message format, not a real signal.</i>';
const SAMPLE_PRICE: Record<string, number> = { XAUUSD: 2650.5, EURUSD: 1.085, GBPUSD: 1.265, USDJPY: 151.2, BTCUSD: 97_000 };

/** A made-up signal of one strategy for the sample messages; candlestick setups wait for their entry. */
export function sampleSignal(strategyId: string, symbol: string, timeframe: number, side: 'BUY' | 'SELL', waits: boolean): ForexAlertSignal {
  const pip = pipSizeOf(symbol);
  const dir = side === 'BUY' ? 1 : -1;
  const entry = SAMPLE_PRICE[symbol] ?? 1;
  const risk = pip * freeStepPips(symbol) * 2.5;
  const stop = entry - dir * risk;
  const target = entry + dir * risk * 2;
  return {
    ownerId: '', settingId: '', strategyId, symbol, timeframe, side, key: 'sample', tradingDay: '', status: 'OPEN',
    entryType: waits ? 'STOP' : 'MARKET', entry, stop, target, target1: messageTarget1(symbol, entry, stop, target), target1Own: false,
    target1Done: false, pipSize: pip, freeStep: 0, freeDone: false, entryAt: new Date(),
  };
}

/** Every paid message of one strategy, in order: the card(s), TP1, the exit at TP2, and a cancelled setup. */
export function forexSampleAlerts(strategyId: string, symbol: string, timeframe: number, side: 'BUY' | 'SELL', waits: boolean): string[] {
  const s = sampleSignal(strategyId, symbol, timeframe, side, waits);
  const closed: ForexAlertSignal = { ...s, status: 'CLOSED', exitReason: 'TARGET', exitPrice: s.target, exitAt: new Date() };
  return [
    ...(waits ? [forexText.setup({ ...s, status: 'WAITING' })] : []),
    forexText.active(s),
    forexText.target1({ ...s, target1Done: true }),
    forexText.exit(closed),
    forexText.cancelled({ ...s, status: 'CANCELLED', exitReason: 'INVALIDATED' }),
  ].map((text) => `${SAMPLE_MARK}\n\n${text}`);
}

/** The free group's messages for the same made-up signal: entry, two steps and the target. */
export function forexSampleFreeAlerts(strategyId: string, symbol: string, timeframe: number, side: 'BUY' | 'SELL', link: string): string[] {
  const s = sampleSignal(strategyId, symbol, timeframe, side, false);
  const step = (s.pipSize ?? pipSizeOf(symbol)) * freeStepPips(symbol) * (side === 'BUY' ? 1 : -1);
  return [
    forexFreeText.entry(s, link),
    forexFreeText.rise(s, s.entry + step),
    forexFreeText.rise(s, s.entry + 2 * step),
    forexFreeText.target(s, s.target, link),
  ].map((text) => `${SAMPLE_MARK.replace('SAMPLE', 'FREE GROUP SAMPLE')}\n\n${text}`);
}
