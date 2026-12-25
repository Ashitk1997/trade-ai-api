import { premiumPlan } from './alert-premium';
import { Underlying } from '../broker/broker.types';
import { averageExit, PART_LABEL, partsOf, soldAfterParts } from '../engine/part-exits';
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
const strike = (s: AlertSignal) => s.strike ?? s.setupStrike ?? Math.round(s.spotEntry / (STRIKE_STEP[s.underlying] ?? 50)) * (STRIKE_STEP[s.underlying] ?? 50);
export const tag = (s: AlertSignal) => `#${strategyCode(s.strategyId)}`;
/** "NIFTY 25650 CE" */
export const contract = (s: AlertSignal) => `${s.underlying} ${strike(s)} ${optionType(s)}`;
/** No target: sold by lots at the strategy's own lines. */
const ownExits = (s: AlertSignal) => s.spotTarget === undefined;
/** Signals without saved lots are old ones, sold in thirds. */
export const lotsOf = (s: Pick<AlertSignal, 'lots'>) => s.lots ?? 3;
const flips = (s: AlertSignal) => Boolean(findStrategy(s.strategyId)?.flips);
const exitPlan = (s: AlertSignal) => (flips(s) ? '🎯 Target: the <b>opposite cloud cross</b> (span A / span B)' : partsOf(lotsOf(s)) === 1 ? '🎯 Exit at the <b>conversion line</b>'
  : `🎯 Exit in ${partsOf(lotsOf(s))} parts, each at the next line: <b>conversion</b> / <b>base</b>, all at the <b>cloud</b>`);
/** Lots as a part of the whole position, in the smallest numbers: 2 of 6 is 1/3. */
function fraction(some: number, all: number): string {
  let [a, b] = [some, all];
  while (b) [a, b] = [b, a % b];
  return `${some / a}/${all / a}`;
}
const targets = (s: AlertSignal, tp1: string, tp2: string) => (ownExits(s) ? [exitPlan(s)] : [`🎯 TP1   <b>${tp1}</b>`, `🎯 TP2   <b>${tp2}</b>`]);
const hasPremiums = (s: AlertSignal) => s.premiumEntry !== undefined && s.premiumStop !== undefined
  && (ownExits(s) || (s.premiumTarget1 !== undefined && s.premiumTarget !== undefined));
const hasSetupPremiums = (s: AlertSignal) => s.setupPremiumEntry !== undefined && s.setupPremiumStop !== undefined
  && (ownExits(s) || (s.setupPremiumTarget1 !== undefined && s.setupPremiumTarget !== undefined));
const index = (s: AlertSignal, value: number) => `${s.underlying} ${num(value)}`;
const tp1Index = (s: AlertSignal) => s.spotTarget1 ?? s.alertTarget1 ?? (s.spotEntry + (s.spotTarget ?? s.spotEntry)) / 2;
const tp2Index = (s: AlertSignal) => index(s, s.spotTarget ?? s.spotEntry);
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
/** Replies to the signal card (active, TP1, exit, cancelled): short, without time or disclaimer; the card has both. */
const reply = (lines: string[]) => lines.join('\n');

const whole = (value: number) => Math.round(value);

/** Free group: a message for every rise of this many premium points above the entry. */
export const FREE_STEP = 5;
const SHORT_DISCLAIMER = `⚠️ <i>${escapeHtml('Not SEBI registered · Educational only · Not investment advice')}</i>`;
const premiumLine = (link: string) => (link
  ? `🔒 SL &amp; targets in our premium group\n👉 <a href="${escapeHtml(link)}"><b>Join premium</b></a>`
  : '🔒 SL &amp; targets in our premium group');

/**
 * Free group messages: the entry only (no SL or targets), sent once the premium is FREE_STEP above it, then a reply for
 * each further FREE_STEP ("₹125 ++") and one when the target is reached.
 */
export const freeText = {
  entry: (s: AlertSignal, link: string) => withDisclaimer([
    `<b>🇮🇳 INDEX OPTION SIGNAL</b>`,
    LINE,
    '',
    `${dot(s)} <b>${tag(s)}  ${contract(s)}  BUY ${rs(s.premiumEntry ?? 0)}</b>`,
    '',
    premiumLine(link),
    ...footer(s, s.entryAt),
  ]),
  rise: (s: AlertSignal, price: number) => [
    `🚀 <b>${rs(price)} ++</b>  ·  <b>${tag(s)}</b>`,
    `${contract(s)}  <i>${rs(s.premiumEntry ?? 0)} → ${rs(price)}</i>  <b>${signed(whole(price) - whole(s.premiumEntry ?? 0), 'pts')}</b>`,
    SHORT_DISCLAIMER,
  ].join('\n'),
  target: (s: AlertSignal, price: number, link: string) => withDisclaimer([
    `<b>🎯 TARGET DONE ${rs(price)}</b>  ·  <b>${tag(s)}</b>`,
    LINE,
    '',
    `${dot(s)} <b>${contract(s)}</b>`,
    `${rs(s.premiumEntry ?? 0)} → <b>${rs(price)}</b>   ✅ <b>${signed(whole(price) - whole(s.premiumEntry ?? 0), 'points')}</b>`,
    '',
    premiumLine(link),
    ...footer(s),
  ]),
};

/** Option points from the whole-rupee prices the messages show; with TP1 reached, half was booked there. */
export function optionPoints(s: AlertSignal, exit: number): number | undefined {
  if (s.premiumEntry === undefined) return undefined;
  const marks = s.partMarks ?? [];
  if (marks.some((mark) => mark.premium === undefined)) return undefined;
  const out = marks.length
    ? averageExit(lotsOf(s), marks.map((mark) => whole(mark.premium!)), whole(exit))
    : s.target1Done && s.premiumTarget1 !== undefined ? (whole(s.premiumTarget1) + whole(exit)) / 2 : whole(exit);
  return whole(out - whole(s.premiumEntry));
}

/**
 * HIGH: the best option price after the entry (to the exit), and its whole points over the entry (0 or more).
 * Undefined before the option had a price.
 */
export function alertHigh(s: AlertSignal): { high?: number; highPoints?: number } {
  if (s.premiumEntry === undefined || s.premiumHigh === undefined) return {};
  const high = Math.max(s.premiumHigh, exitPremium(s) ?? 0);
  return { high, highPoints: Math.max(0, Math.round(high - s.premiumEntry)) };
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
  TARGET: 'TP2', CONVERSION: 'Conversion', BASE: 'Base line', CLOUD: 'Cloud', STOP_LOSS: 'SL', BREAKEVEN: 'Cost', SQUARE_OFF: '3:15 exit', LATE_SQUARE_OFF: 'Next day',
};

/** Title of the exit message, and the planned premium at that exit. */
function exitTitle(s: AlertSignal): { title: string; planned?: number } {
  switch (s.exitReason) {
    case 'TARGET': return { title: '🏆 TP2 HIT', planned: s.premiumTarget };
    case 'CONVERSION': return { title: '✂️ EXIT: CONVERSION LINE' };
    case 'BASE': return { title: '✂️ EXIT: BASE LINE' };
    case 'CLOUD': return { title: '☁️ EXIT: CLOUD' };
    case 'STOP_LOSS': return { title: '🛑 SL HIT', planned: s.premiumStop };
    case 'BREAKEVEN': return { title: '🛡️ SL HIT AT COST', planned: s.premiumEntry };
    case 'SQUARE_OFF': return { title: '⏰ EXIT 3:15 PM' };
    case 'LATE_SQUARE_OFF': return { title: '⏰ CLOSED NEXT DAY' };
    default: return { title: '🏁 EXIT' };
  }
}

/**
 * Telegram cards (HTML) in the trading-group style: the signal card ("#BE NIFTY 25100 PE", then BUY, TP1, TP2 and SL,
 * time and disclaimer), and short replies to it without time or disclaimer. Prices are option premiums once the option is bought; before that, and when no option price was found,
 * index levels. The strategy codes are in strategy.registry.ts.
 */
export const alertText = {
  /**
   * The signal card, sent when the setup is found. The option is bought only at the entry, so its prices are estimates
   * (setupPremiumPlan); without them, index levels.
   */
  setup: (s: AlertSignal) => {
    const tp1 = tp1Index(s);
    if (hasSetupPremiums(s)) {
      return withDisclaimer([
        `<b>🇮🇳 INDEX OPTION SIGNAL</b>`,
        LINE,
        '',
        `${dot(s)} <b>${tag(s)}  ${contract(s)}</b>`,
        `<b>BUY ~${rs(s.setupPremiumEntry!)}</b>`,
        '',
        ...targets(s, `~${rs(s.setupPremiumTarget1 ?? 0)}`, `~${rs(s.setupPremiumTarget ?? 0)}`),
        '',
        `🛑 SL     <b>~${rs(s.setupPremiumStop!)}</b>`,
        '',
        '⏳ <i>Waiting for entry. Approx premiums; exact prices come with ✅ ACTIVE.</i>',
        '',
        ...footer(s),
      ]);
    }
    const trigger = s.entryType === 'MARKET' ? 'now, near' : s.entryType === 'LIMIT' ? 'when it comes back to' : s.side === 'BUY' ? 'above' : 'below';
    return withDisclaimer([
      `<b>🇮🇳 INDEX OPTION SIGNAL</b>`,
      LINE,
      '',
      `${dot(s)} <b>${tag(s)}  ${contract(s)}</b>`,
      `<b>BUY</b> <i>${s.underlying} ${trigger}</i> <b>${num(s.spotEntry)}</b>`,
      '',
      ...targets(s, index(s, tp1), tp2Index(s)),
      '',
      `🛑 SL     <b>${index(s, s.spotStop)}</b>`,
      '',
      '⏳ <i>Waiting for entry. Premium levels come when it is ACTIVE.</i>',
      '',
      ...footer(s),
    ]);
  },
  /** A reply to the signal card when the index reaches the entry: the option's real premium and its levels. */
  entry: (s: AlertSignal) => {
    const tp1 = tp1Index(s);
    const levels = hasPremiums(s)
      ? { buy: rs(s.premiumEntry!), tp1: rs(s.premiumTarget1 ?? 0), tp2: rs(s.premiumTarget ?? 0), sl: rs(s.premiumStop!) }
      : {
        buy: `at ${index(s, s.spotAtEntry ?? s.spotEntry)}`, tp1: index(s, tp1), tp2: tp2Index(s), sl: index(s, s.spotStop),
      };
    return reply([
      `<b>✅ ACTIVE</b>  ·  <b>${tag(s)}</b>`,
      LINE,
      '',
      `${dot(s)} <b>${contract(s)}  BUY ${levels.buy}</b>`,
      '',
      ...targets(s, levels.tp1, levels.tp2),
      '',
      `🛑 SL     <b>${levels.sl}</b>`,
      ...(s.expiry ? ['', expiryText(s.expiry).replace(/ {2}· {2}$/, '')] : []),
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
        : `➡️ Next TP2 <b>${tp2Index(s)}</b>  ·  SL <b>${index(s, s.spotStop)}</b>`;
    return reply([
      `<b>🎯 TP1 HIT</b>  ·  <b>${tag(s)}</b>`,
      LINE,
      '',
      `${dot(s)} <b>${contract(s)}</b>`,
      `${s.premiumEntry === undefined ? '' : `${rs(s.premiumEntry)} → `}<b>${hit}</b>${gain}`,
      '',
      next,
    ]);
  },
  /** The last `count` parts were just due. */
  parts: (s: AlertSignal, count: number) => {
    const marks = s.partMarks ?? [];
    const now = marks.slice(-count);
    const sold = soldAfterParts(lotsOf(s), 1, marks.length);
    const booked = sold - soldAfterParts(lotsOf(s), 1, marks.length - count);
    const { premium, spot } = now[now.length - 1];
    const gain = premium === undefined || s.premiumEntry === undefined ? undefined : whole(premium) - whole(s.premiumEntry);
    return reply([
      `<b>✂️ BOOK ${fraction(booked, lotsOf(s))}</b>  ·  <b>${tag(s)}</b>`,
      LINE,
      '',
      `${dot(s)} <b>${contract(s)}</b>`,
      gain === undefined ? `<b>${index(s, spot)}</b>` : `${rs(s.premiumEntry!)} → <b>${rs(premium!)}</b>   <b>${signed(gain, 'pts')}</b>`,
      `<i>Closed beyond the ${now.map((mark) => PART_LABEL[mark.part] ?? mark.part).join(' and ')}</i>`,
      '',
      `➡️ ${fraction(lotsOf(s) - sold, lotsOf(s))} left  ·  SL <b>${s.premiumStop === undefined ? index(s, s.spotStop) : rs(s.premiumStop)}</b>`,
    ]);
  },
  exit: (s: AlertSignal) => {
    const { title } = exitTitle(s);
    const price = exitPremium(s);
    const gained = price === undefined ? undefined : optionPoints(s, price);
    const result = gained !== undefined
      ? `${gained > 0 ? '✅' : gained < 0 ? '❌' : '➖'} <b>${signed(gained, 'points')}</b>${s.target1Done ? '  <i>(both halves)</i>' : s.partMarks?.length ? '  <i>(all parts)</i>' : ''}`
      : s.points !== undefined ? `${s.points > 0 ? '✅' : s.points < 0 ? '❌' : '➖'} <b>${signed(s.points, 'index points')}</b>` : '';
    return reply([
      `<b>${title}</b>  ·  <b>${tag(s)}</b>`,
      LINE,
      '',
      `${dot(s)} <b>${contract(s)}</b>`,
      ...(price !== undefined ? [`${s.premiumEntry === undefined ? '' : `${rs(s.premiumEntry)} → `}<b>${rs(price)}</b>`] : []),
      ...(s.exitReason === 'LATE_SQUARE_OFF' ? ['<i>The server was down at 3:15 PM.</i>'] : []),
      ...(result ? ['', result] : []),
      ...(() => {
        const { high, highPoints } = alertHigh(s);
        return high === undefined ? [] : [`🚀 HIGH <b>${rs(high)}</b>  <b>${signed(highPoints!, 'pts')}</b>`];
      })(),
    ]);
  },
  cancelled: (s: AlertSignal) => reply([
    `<b>❎ SETUP CANCELLED</b>  ·  <b>${tag(s)}</b>`,
    LINE,
    '',
    `${dot(s)} <b>${contract(s)}</b>`,
    escapeHtml(CANCEL_TEXT[s.exitReason ?? ''] ?? String(s.exitReason ?? '')),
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
  const { base, waiting, open, closed } = sampleSignals(strategyId, underlying, timeframe, day, side, halves);
  if (ownExits(base)) {
    const spot = (steps: number) => base.spotEntry + (base.spotEntry - base.spotStop) * steps;
    const marks = [
      { part: 'CONVERSION', spot: spot(1.5), premium: open.premiumEntry! + 20 }, { part: 'BASE', spot: spot(1), premium: open.premiumEntry! + 14 },
    ];
    const whole = flips(base);
    return [
      alertText.setup(waiting),
      alertText.entry(open),
      ...(whole ? [] : [alertText.parts({ ...open, partMarks: marks.slice(0, 1) }, 1), alertText.parts({ ...open, partMarks: marks }, 1)]),
      alertText.exit({ ...closed, exitReason: 'CLOUD', ...(whole ? {} : { partMarks: marks }), spotAtExit: spot(0.4), premiumAtExit: open.premiumEntry! + 6 }),
      alertText.cancelled({ ...base, status: 'CANCELLED', exitReason: 'INVALIDATED' }),
    ].map((text) => `${SAMPLE_MARK}\n\n${text}`);
  }
  const messages = [
    alertText.setup(waiting),
    alertText.entry(open),
    alertText.target1(halves ? { ...open, target1Done: true } : { ...open, alertTarget1Done: true }),
    alertText.exit(closed),
    alertText.cancelled({ ...base, status: 'CANCELLED', exitReason: 'INVALIDATED' }),
  ];
  return messages.map((text) => `${SAMPLE_MARK}\n\n${text}`);
}

/** The free group's messages for the same made-up signal: entry, two rises and the target. */
export function sampleFreeAlerts(
  strategyId: string, underlying: Underlying, timeframe: number, day: string, side: 'BUY' | 'SELL', halves: boolean, link: string,
): string[] {
  const { open } = sampleSignals(strategyId, underlying, timeframe, day, side, halves);
  const entry = Math.round(open.premiumEntry!);
  const messages = [
    freeText.entry(open, link),
    freeText.rise(open, entry + FREE_STEP),
    freeText.rise(open, entry + 2 * FREE_STEP),
    ...(open.premiumTarget === undefined ? [] : [freeText.target(open, open.premiumTarget, link)]),
  ];
  return messages.map((text) => `${SAMPLE_MARK.replace('SAMPLE', 'FREE GROUP SAMPLE')}\n\n${text}`);
}

function sampleSignals(strategyId: string, underlying: Underlying, timeframe: number, day: string, side: 'BUY' | 'SELL', halves: boolean) {
  const dir = side === 'BUY' ? 1 : -1;
  const spot = SAMPLE_SPOT[underlying];
  const risk = Math.round(spot * 0.001);
  const entry = spot + dir * 5;
  const step = STRIKE_STEP[underlying];
  const inParts = Boolean(findStrategy(strategyId)?.partExits);
  const base: AlertSignal = {
    ownerId: '', settingId: '', strategyId, underlying, timeframe, side, tradingDay: day, barTime: 0, status: 'WAITING',
    entryType: inParts ? 'MARKET' : 'STOP', spotEntry: entry, spotStop: entry - dir * risk,
    ...(inParts ? {} : { spotTarget: entry + dir * risk * 2 }),
    ...(inParts ? {} : halves ? { spotTarget1: entry + dir * risk } : { alertTarget1: entry + dir * risk }),
    target1Done: false, alertTarget1Done: false, exitRequested: false, lots: inParts ? 3 : halves ? 2 : 1, freeStep: 0, freeDone: false,
  };
  const strikeNow = Math.round(entry / step) * step;
  const optionType = side === 'BUY' ? 'CE' : 'PE';
  // An expiry a few days away, so the sample premiums look like a normal day.
  const expiry = new Date(Date.parse(`${day}T00:00:00Z`) + 4 * 86_400_000).toISOString().slice(0, 10);
  const plan = premiumPlan(
    { optionType, strike: strikeNow, expiry }, entry, SAMPLE_PREMIUM[underlying],
    { stop: base.spotStop, target1: base.spotTarget1 ?? base.alertTarget1, target: base.spotTarget }, Date.parse(`${day}T10:00:00+05:30`) / 1000,
  );
  const waiting: AlertSignal = {
    ...base, setupStrike: strikeNow, setupPremiumEntry: plan.entry, setupPremiumStop: plan.stop,
    setupPremiumTarget1: plan.target1, setupPremiumTarget: plan.target,
  };
  const open: AlertSignal = {
    ...base, status: 'OPEN', spotAtEntry: entry, strike: strikeNow, optionType, expiry,
    premiumEntry: plan.entry, premiumStop: plan.stop, premiumTarget1: plan.target1, premiumTarget: plan.target,
  };
  const closed: AlertSignal = {
    ...open, status: 'CLOSED', exitReason: 'TARGET', target1Done: halves, spotAtExit: base.spotTarget,
    premiumAtExit: plan.target, points: halves ? risk * 1.5 : risk * 2,
  };
  return { base, waiting, open, closed };
}
