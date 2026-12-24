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
  lines.push('', '<i>Alert only — not investment advice. Test phase.</i>');
  return lines.join('\n');
}
