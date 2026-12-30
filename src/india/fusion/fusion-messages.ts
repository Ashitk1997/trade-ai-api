import type { IndiaFusionSnapshot } from './fusion.schema';

const num = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 2 });
const rs = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 1 })}`;
const signed = (value?: number | null) => (value === undefined || value === null ? '—' : `${value > 0 ? '+' : ''}${value}`);

/** RSS titles come with entities; decode the common ones, then escape for Telegram HTML. */
export function telegramSafe(text: string): string {
  return text
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function shortDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' });
}

type FusionAlert = Pick<IndiaFusionSnapshot,
  'underlying' | 'decision' | 'confidence' | 'score' | 'spot' | 'technical' | 'options' | 'news' | 'pcr' | 'support'
  | 'resistance' | 'expiryDay' | 'expiry' | 'reasons' | 'plan' | 'explanation'>;

/** Telegram alert of a BUY CE / BUY PE decision (HTML). Never shows lots. */
export function fusionAlertText(snapshot: FusionAlert): string {
  const call = snapshot.decision === 'BUY_CE';
  const plan = snapshot.plan;
  const lines = [
    `🤖 <b>India Fusion AI · ${snapshot.underlying}</b>`,
    `${call ? '🟢' : '🔴'} <b>${call ? 'BUY CE' : 'BUY PE'}</b>  ·  confidence <b>${snapshot.confidence}%</b>`,
    '',
    `📍 Spot <b>${num(snapshot.spot)}</b>`,
  ];
  if (plan?.strike && plan.optionType) {
    const premium = plan.premiumEntry ? ` @ <b>${rs(plan.premiumEntry)}</b>` : '';
    const expiry = snapshot.expiry ? ` (${shortDay(snapshot.expiry)})` : '';
    lines.push(`🎫 ${snapshot.underlying} ${plan.strike} ${plan.optionType}${expiry}${premium}`);
  }
  if (plan) {
    lines.push(`🎯 Index  SL <b>${num(plan.stop)}</b>  ·  TP1 <b>${num(plan.target1)}</b>  ·  TP2 <b>${num(plan.target2)}</b>`);
    if (plan.premiumEntry && plan.premiumStop !== undefined && plan.premiumTarget2 !== undefined) {
      const tp1 = plan.premiumTarget1 !== undefined ? `  ·  TP1 <b>${rs(plan.premiumTarget1)}</b>` : '';
      lines.push(`💰 Premium (est.)  SL <b>${rs(plan.premiumStop)}</b>${tp1}  ·  TP2 <b>${rs(plan.premiumTarget2)}</b>`);
    }
  }
  lines.push('', `📊 Score <b>${signed(snapshot.score)}</b>  ·  Technical ${signed(snapshot.technical)}  ·  Options ${signed(snapshot.options)}  ·  News ${signed(snapshot.news)}`);
  if (snapshot.pcr !== undefined) {
    const walls = snapshot.support && snapshot.resistance ? `  ·  S ${snapshot.support} / R ${snapshot.resistance}` : '';
    lines.push(`🧮 PCR ${snapshot.pcr}${walls}`);
  }
  const reasons = [...(snapshot.reasons?.technical ?? []).slice(0, 4), ...(snapshot.reasons?.options ?? []).slice(0, 2)];
  for (const reason of reasons) lines.push(`• ${telegramSafe(reason)}`);
  for (const note of snapshot.reasons?.notes ?? []) lines.push(`⚠️ ${telegramSafe(note)}`);
  if (snapshot.explanation) lines.push('', `🧠 ${telegramSafe(snapshot.explanation)}`);
  lines.push('', '<i>Alert only — not investment advice. Paper-traded for testing.</i>');
  return lines.join('\n');
}

type TradeView = Pick<import('./fusion.schema').IndiaFusionTrade,
  'underlying' | 'strike' | 'optionType' | 'premiumEntry' | 'premiumHigh' | 'premiumExit' | 'spotTarget1' | 'lastPrice'
  | 'exitReason' | 'points' | 'netPnl' | 'slTrail' | 'spotEntry'>;

const name = (trade: TradeView) => `${trade.underlying} ${trade.strike} ${trade.optionType}`;
const money = (value: number) => `${value < 0 ? '−' : '+'}₹${Math.abs(Math.round(value)).toLocaleString('en-IN')}`;
const pts = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(Math.round(value * 10) / 10)} pts`;

/** Reply when the index reaches TP1 (1:1). The trade runs on to TP2 or the stop loss, which the SL trail moves to the entry. */
export function fusionTarget1Text(trade: TradeView): string {
  const now = trade.lastPrice ? `  ·  premium <b>${rs(trade.lastPrice)}</b>` : '';
  return `✅ <b>TP1 hit</b> · ${name(trade)}\nIndex ${num(trade.spotTarget1)}${now}\n${trade.slTrail
    ? `🔒 SL moved to entry <b>${num(trade.spotEntry)}</b>\n<i>Paper trade runs on to TP2 or the entry.</i>`
    : '<i>Paper trade runs on to TP2 or SL.</i>'}`;
}

const EXIT_LABEL: Record<string, string> = {
  TARGET: '🎯 <b>TP2 hit</b>', STOP_LOSS: '🛑 <b>Stop loss</b>', BREAKEVEN: '🔒 <b>SL at entry</b> (after TP1)', SQUARE_OFF: '⏰ <b>3:15 square-off</b>', REVERSED: '🔁 <b>Closed for the opposite call</b>',
};

/** Reply when a paper trade ends: premium in and out, option points, HIGH and the net result. No lots. */
export function fusionExitText(trade: TradeView): string {
  const high = Math.max(trade.premiumHigh ?? 0, trade.premiumExit ?? 0);
  const lines = [
    `${EXIT_LABEL[trade.exitReason ?? ''] ?? trade.exitReason} · ${name(trade)}`,
    `Premium ${rs(trade.premiumEntry)} → <b>${rs(trade.premiumExit ?? trade.premiumEntry)}</b>  <b>${pts(trade.points ?? 0)}</b>`,
  ];
  if (high > trade.premiumEntry) lines.push(`🚀 HIGH <b>${rs(high)}</b>  <b>${pts(high - trade.premiumEntry)}</b>`);
  lines.push(`💰 P&amp;L <b>${money(trade.netPnl ?? 0)}</b> (net of charges)`, '<i>Paper trade — no order placed.</i>');
  return lines.join('\n');
}

const REPORT_REASON = { TARGET: 'TP2', STOP_LOSS: 'SL', BREAKEVEN: 'SL at entry', SQUARE_OFF: '3:15', REVERSED: 'reversed' };

/** The day's paper trades, sent once after the close. */
export function fusionReportText(day: string, trades: TradeView[]): string {
  const total = trades.reduce((sum, trade) => sum + (trade.netPnl ?? 0), 0);
  const points = trades.reduce((sum, trade) => sum + (trade.points ?? 0), 0);
  const wins = trades.filter((trade) => (trade.netPnl ?? 0) > 0).length;
  const lines = [
    `📒 <b>India Fusion AI · paper trades · ${shortDay(day)}</b>`,
    `${trades.length} ${trades.length === 1 ? 'trade' : 'trades'}  ·  ${wins} won  ·  <b>${pts(points)}</b>  ·  <b>${money(total)}</b>`,
    '',
  ];
  for (const trade of trades) {
    const icon = (trade.netPnl ?? 0) > 0 ? '🟢' : (trade.netPnl ?? 0) < 0 ? '🔴' : '⚪';
    const reason = (REPORT_REASON as Record<string, string>)[trade.exitReason ?? ''] ?? '';
    lines.push(`${icon} ${name(trade)}  ${rs(trade.premiumEntry)} → ${rs(trade.premiumExit ?? trade.premiumEntry)}  ${pts(trade.points ?? 0)}  ${money(trade.netPnl ?? 0)}  <i>${reason}</i>`);
  }
  if (!trades.length) lines.push('No paper trade today.');
  lines.push('', '<i>P&amp;L net of estimated charges. Paper trades — no orders.</i>');
  return lines.join('\n');
}
