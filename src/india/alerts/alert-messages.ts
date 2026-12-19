import { premiumPlan } from './alert-premium';
import { Underlying } from '../broker/broker.types';
import { findStrategy, strategyCode } from '../strategy/strategy.registry';
import { AlertSignal } from './alert.schemas';

/** Telegram HTML (parse_mode HTML): only these three characters must be escaped. */
export const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const DISCLAIMER_LINES = [
  'Not SEBI registered. Educational only — not investment advice.',
  'Trading involves risk. No guaranteed profits. Trade at your own risk.',
  'We are not responsible for losses. No refund policy.',
];
/** At the end of every India alert, the same words as the forex alerts. */
export const ALERT_DISCLAIMER = ['⚠️ <b>DISCLAIMER</b>', ...DISCLAIMER_LINES.map((line) => `<i>${escapeHtml(line)}</i>`)].join('\n');

const LINE = '━━━━━━━━━━━━━━━━━━━━';
const STRIKE_STEP: Record<string, number> = { NIFTY: 50, BANKNIFTY: 100, SENSEX: 100 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const num = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
/** Premiums in whole rupees, as trading groups write them. */
const rs = (value: number) => `₹${Math.round(value).toLocaleString('en-IN')}`;
const signed = (value: number, unit: string) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.round(Math.abs(value) * 100) / 100} ${unit}`;
const optionType = (s: AlertSignal) => s.optionType ?? (s.side === 'BUY' ? 'CE' : 'PE');
/** Calls green, puts red: both are bought. */
const dot = (s: AlertSignal) => (optionType(s) === 'CE' ? '🟢' : '🔴');
/** The ATM strike when the option is known; before the entry, the strike nearest the entry level. */
const strike = (s: AlertSignal) => s.strike ?? Math.round(s.spotEntry / (STRIKE_STEP[s.underlying] ?? 50)) * (STRIKE_STEP[s.underlying] ?? 50);
export const tag = (s: AlertSignal) => `#${strategyCode(s.strategyId)}`;
/** "NIFTY 25650 CE" */
export const contract = (s: AlertSignal) => `${s.underlying} ${strike(s)} ${optionType(s)}`;
const strategyLine = (s: AlertSignal) =>
  `<i>${escapeHtml(findStrategy(s.strategyId)?.name ?? s.strategyId)} · ${s.timeframe}m</i>`;
const hasPremiums = (s: AlertSignal) => s.premiumEntry !== undefined && s.premiumStop !== undefined
  && s.premiumTarget1 !== undefined && s.premiumTarget !== undefined;
const index = (s: AlertSignal, value: number) => `${s.underlying} ${num(value)}`;
const tp1Index = (s: AlertSignal) => s.spotTarget1 ?? s.alertTarget1 ?? (s.spotEntry + s.spotTarget) / 2;
/** "1:2": how far a level is from the entry, counted in stop-loss distances on the index. */
function ratio(s: AlertSignal, level: number): string {
  const risk = Math.abs(s.spotEntry - s.spotStop);
  if (!risk) return '';
  return `1:${Math.round((Math.abs(level - s.spotEntry) / risk) * 10) / 10}`;
}
function clock(at?: Date): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
    .format(at ?? new Date()).toUpperCase();
}
const expiryText = (expiry?: string) => {
  if (!expiry) return '';
  const [, month, day] = expiry.split('-');
  return `📅 ${Number(day)} ${MONTHS[Number(month) - 1]} expiry  ·  `;
};
/** Footer: expiry and IST time. */
const footer = (s: AlertSignal, at?: Date) => [LINE, `${expiryText(s.expiry)}🕐 ${clock(at)} IST`];
const withDisclaimer = (lines: string[]) => [...lines, LINE, ALERT_DISCLAIMER].join('\n');

const whole = (value: number) => Math.round(value);

/** Option points from the whole-rupee prices the messages show; with TP1 reached, half was booked there. */
export function optionPoints(s: AlertSignal, exit: number): number | undefined {
  if (s.premiumEntry === undefined) return undefined;
  const out = s.target1Done && s.premiumTarget1 !== undefined ? (whole(s.premiumTarget1) + whole(exit)) / 2 : whole(exit);
  return whole(out - whole(s.premiumEntry));
}

const CANCEL_TEXT: Record<string, string> = {
  INVALIDATED: 'Stop loss came before the entry',
  MISSED: 'Target came before the entry',
  SESSION_END: 'Entry not reached today',
  STOPPED: 'Alert switched off',
};

/** The option's price at the exit: its real price, else the planned level; undefined when neither is known. */
export function exitPremium(s: AlertSignal): number | undefined {
  if (s.exitReason === 'LATE_SQUARE_OFF') return undefined;
  return s.premiumAtExit ?? exitTitle(s).planned;
}

/** Short result for a report: TP2, SL, cost, 3:15. */
export const EXIT_SHORT: Record<string, string> = {
  TARGET: 'TP2', STOP_LOSS: 'SL', BREAKEVEN: 'SL at cost', SQUARE_OFF: '3:15 exit', LATE_SQUARE_OFF: 'Next day',
};

/** Title of the exit message, and the planned premium at that exit. */
function exitTitle(s: AlertSignal): { title: string; planned?: number } {
  switch (s.exitReason) {
    case 'TARGET': return { title: '🏆 TP2 HIT', planned: s.premiumTarget };
    case 'STOP_LOSS': return { title: '🛑 SL HIT', planned: s.premiumStop };
    case 'BREAKEVEN': return { title: '🛡️ SL HIT AT COST', planned: s.premiumEntry };
    case 'SQUARE_OFF': return { title: '⏰ EXIT 3:15 PM' };
    case 'LATE_SQUARE_OFF': return { title: '⏰ CLOSED NEXT DAY' };
    default: return { title: '🏁 EXIT' };
  }
}

/**
 * Telegram cards (HTML) in the trading-group style: "#BE NIFTY 25100 PE BUY ₹120", TP1 (1:1), TP2 and SL, then the
 * disclaimer. Prices are option premiums once the option is bought; before that, and when no option price was found,
 * index levels. The strategy codes are in strategy.registry.ts.
 */
export const alertText = {
  setup: (s: AlertSignal) => withDisclaimer([
    `<b>⏳ SETUP READY</b>  ·  <b>${tag(s)}</b>`,
    LINE,
    '',
    `${dot(s)} <b>${contract(s)}</b>`,
    `BUY when ${s.underlying} ${s.entryType === 'LIMIT' ? 'comes back to' : s.side === 'BUY' ? 'breaks above' : 'breaks below'} <b>${num(s.spotEntry)}</b>`,
    '',
    `🛑 Index SL  <b>${num(s.spotStop)}</b>`,
    `🎯 Index target  <b>${num(s.spotTarget)}</b>`,
    '',
    strategyLine(s),
    ...footer(s),
  ]),
  entry: (s: AlertSignal) => {
    const tp1 = tp1Index(s);
    const levels = hasPremiums(s)
      ? { buy: rs(s.premiumEntry!), tp1: rs(s.premiumTarget1!), tp2: rs(s.premiumTarget!), sl: rs(s.premiumStop!) }
      : {
        buy: `at ${index(s, s.spotAtEntry ?? s.spotEntry)}`, tp1: index(s, tp1), tp2: index(s, s.spotTarget), sl: index(s, s.spotStop),
      };
    return withDisclaimer([
      `<b>🇮🇳 INDEX OPTION SIGNAL</b>`,
      LINE,
      '',
      `${dot(s)} <b>${tag(s)}  ${contract(s)}  BUY ${levels.buy}</b>`,
      '',
      `🎯 TP1   <b>${levels.tp1}</b>   <i>(${ratio(s, tp1)})</i>`,
      `🎯 TP2   <b>${levels.tp2}</b>   <i>(${ratio(s, s.spotTarget)})</i>`,
      '',
      `🛑 SL     <b>${levels.sl}</b>`,
      ...(s.lots ? ['', `📦 Qty    <b>${s.lots} lot${s.lots === 1 ? '' : 's'}</b>${s.lotSize ? `  <i>(${s.lots * s.lotSize} qty)</i>` : ''}`] : []),
      '',
      strategyLine(s),
      ...footer(s, s.entryAt),
    ]);
  },
  target1: (s: AlertSignal) => {
    const hit = s.premiumTarget1 === undefined ? index(s, tp1Index(s)) : rs(s.premiumTarget1);
    const gain = s.premiumTarget1 !== undefined && s.premiumEntry !== undefined
      ? `   <b>${signed(whole(s.premiumTarget1) - whole(s.premiumEntry), 'pts')}</b>` : '';
    const next = s.spotTarget1 !== undefined
      // The strategy's own TP1: half is booked and the stop loss moves to the entry.
      ? `✅ Book half  ·  SL moved to cost${s.premiumEntry === undefined ? '' : ` <b>${rs(s.premiumEntry)}</b>`}`
      : s.premiumTarget !== undefined && s.premiumStop !== undefined
        ? `➡️ Next TP2 <b>${rs(s.premiumTarget)}</b>  ·  SL <b>${rs(s.premiumStop)}</b>`
        : `➡️ Next TP2 <b>${index(s, s.spotTarget)}</b>  ·  SL <b>${index(s, s.spotStop)}</b>`;
    return withDisclaimer([
      `<b>🎯 TP1 HIT</b>  ·  <b>${tag(s)}</b>`,
      LINE,
      '',
      `${dot(s)} <b>${contract(s)}</b>`,
      `${s.premiumEntry === undefined ? '' : `${rs(s.premiumEntry)} → `}<b>${hit}</b>${gain}`,
      '',
      next,
      ...footer(s),
    ]);
  },
  exit: (s: AlertSignal) => {
    const { title } = exitTitle(s);
    const price = exitPremium(s);
    const gained = price === undefined ? undefined : optionPoints(s, price);
    const result = gained !== undefined
      ? `${gained > 0 ? '✅' : gained < 0 ? '❌' : '➖'} <b>${signed(gained, 'points')}</b>${s.target1Done ? '  <i>(both halves)</i>' : ''}`
      : s.points !== undefined ? `${s.points > 0 ? '✅' : s.points < 0 ? '❌' : '➖'} <b>${signed(s.points, 'index points')}</b>` : '';
    return withDisclaimer([
      `<b>${title}</b>  ·  <b>${tag(s)}</b>`,
      LINE,
      '',
      `${dot(s)} <b>${contract(s)}</b>`,
      ...(price !== undefined ? [`${s.premiumEntry === undefined ? '' : `${rs(s.premiumEntry)} → `}<b>${rs(price)}</b>`] : []),
      ...(s.exitReason === 'LATE_SQUARE_OFF' ? ['<i>The server was down at 3:15 PM.</i>'] : []),
      ...(result ? ['', result] : []),
      ...footer(s, s.exitAt),
    ]);
  },
  cancelled: (s: AlertSignal) => withDisclaimer([
    `<b>❎ SETUP CANCELLED</b>  ·  <b>${tag(s)}</b>`,
    LINE,
    '',
    `${dot(s)} <b>${contract(s)}</b>`,
    escapeHtml(CANCEL_TEXT[s.exitReason ?? ''] ?? String(s.exitReason ?? '')),
    ...footer(s, s.exitAt),
  ]),
  test: () => withDisclaimer(['✅ <b>India Index Strategies</b>: Telegram alerts are connected to this chat.']),
};

/** Rough levels, only for sample messages. */
const SAMPLE_SPOT: Record<Underlying, number> = { NIFTY: 25_650, BANKNIFTY: 57_200, SENSEX: 84_100 };
const SAMPLE_PREMIUM: Record<Underlying, number> = { NIFTY: 120, BANKNIFTY: 300, SENSEX: 350 };
const SAMPLE_MARK = '🧪 <i>SAMPLE: a test of the message format, not a real signal.</i>';

/**
 * Every message one strategy can send, with made-up levels, in the order they arrive: setup, entry, TP1, exit at the
 * target, and a cancelled setup. Each starts with SAMPLE_MARK.
 */
export function sampleAlerts(strategyId: string, underlying: Underlying, timeframe: number, day: string, side: 'BUY' | 'SELL', halves: boolean): string[] {
  const dir = side === 'BUY' ? 1 : -1;
  const spot = SAMPLE_SPOT[underlying];
  const risk = Math.round(spot * 0.001);
  const entry = spot + dir * 5;
  const step = STRIKE_STEP[underlying];
  const base: AlertSignal = {
    ownerId: '', settingId: '', strategyId, underlying, timeframe, side, tradingDay: day, barTime: 0, status: 'WAITING',
    entryType: 'STOP', spotEntry: entry, spotStop: entry - dir * risk, spotTarget: entry + dir * risk * 2,
    ...(halves ? { spotTarget1: entry + dir * risk } : { alertTarget1: entry + dir * risk }),
    target1Done: false, alertTarget1Done: false, exitRequested: false, lots: halves ? 2 : 1,
  };
  const strikeNow = Math.round(entry / step) * step;
  const optionType = side === 'BUY' ? 'CE' : 'PE';
  // An expiry a few days away, so the sample premiums look like a normal day.
  const expiry = new Date(Date.parse(`${day}T00:00:00Z`) + 4 * 86_400_000).toISOString().slice(0, 10);
  const plan = premiumPlan(
    { optionType, strike: strikeNow, expiry }, entry, SAMPLE_PREMIUM[underlying],
    { stop: base.spotStop, target1: base.spotTarget1 ?? base.alertTarget1, target: base.spotTarget }, Date.parse(`${day}T10:00:00+05:30`) / 1000,
  );
  const open: AlertSignal = {
    ...base, status: 'OPEN', spotAtEntry: entry, strike: strikeNow, optionType, expiry,
    premiumEntry: plan.entry, premiumStop: plan.stop, premiumTarget1: plan.target1, premiumTarget: plan.target,
  };
  const closed: AlertSignal = {
    ...open, status: 'CLOSED', exitReason: 'TARGET', target1Done: halves, spotAtExit: base.spotTarget,
    premiumAtExit: plan.target, points: halves ? risk * 1.5 : risk * 2,
  };
  const messages = [
    alertText.setup(base),
    alertText.entry(open),
    alertText.target1(halves ? { ...open, target1Done: true } : { ...open, alertTarget1Done: true }),
    alertText.exit(closed),
    alertText.cancelled({ ...base, status: 'CANCELLED', exitReason: 'INVALIDATED' }),
  ];
  return messages.map((text) => `${SAMPLE_MARK}\n\n${text}`);
}
