import { classifyNewsEventType } from './news-event-patterns';
import type { AggregatedImpact } from './news-impact-scoring.util';
import type { GoldDirection } from './news-impact.types';
import type { EconomicNews } from './schemas/economic-news.schema';

export type PreReleaseOutlook = AggregatedImpact & {
  scenarios: string[];
};

export function buildSurpriseScenarios(
  event: Pick<EconomicNews, 'event' | 'forecast' | 'previous'>,
): string[] {
  const type = classifyNewsEventType(event.event);
  const name = event.event.toLowerCase();
  const inverse = /unemployment|jobless claims/i.test(name);
  const consensus = event.forecast?.trim() ? `forecast ${event.forecast}` : 'consensus';
  const lines: string[] = [];

  const onBeat = (usdFirm: boolean) => (usdFirm ? 'XAU likely ↓ (USD firm)' : 'XAU likely ↑ (USD soft)');
  const onMiss = (usdFirm: boolean) => (usdFirm ? 'XAU likely ↑ (USD soft)' : 'XAU likely ↓ (USD firm)');

  if (type === 'FOMC' || /speech|statement|minutes/i.test(event.event)) {
    lines.push('Hawkish surprise → XAU likely ↓ · yields/USD bid');
    lines.push('Dovish surprise → XAU likely ↑ · USD soft');
    lines.push('Neutral tone → whipsaw — wait for initial spike to settle');
    return lines;
  }

  if (inverse) {
    lines.push(`Above ${consensus} → ${onBeat(false)}`);
    lines.push(`Below ${consensus} → ${onMiss(false)}`);
  } else if (type === 'CPI' || /\bppi\b/i.test(name) || /\bpce\b/i.test(name)) {
    lines.push(`Hotter than ${consensus} → ${onBeat(true)}`);
    lines.push(`Softer than ${consensus} → ${onMiss(true)}`);
  } else if (type === 'NFP' || /retail sales/i.test(name) || /ism/i.test(name)) {
    lines.push(`Stronger than ${consensus} → ${onBeat(true)}`);
    lines.push(`Weaker than ${consensus} → ${onMiss(true)}`);
  } else {
    lines.push(`Beat ${consensus} → ${onBeat(true)}`);
    lines.push(`Miss ${consensus} → ${onMiss(true)}`);
  }

  lines.push('In-line → two-sided spike; confirm on 5m close before bias');
  return lines;
}

export function goldOutlookHeadline(direction: GoldDirection): string {
  switch (direction) {
    case 'GOLD_BULLISH':
      return '🟡 Bullish XAU lean';
    case 'GOLD_BEARISH':
      return '⚫ Bearish XAU lean';
    case 'GOLD_MIXED':
      return '⚖️ Mixed / two-sided';
    default:
      return '⚪ Neutral / wait for data';
  }
}

export function confidenceLabelHuman(label: string): string {
  if (label === 'PRE_RELEASE') return 'pre-release model';
  if (label === 'LOW_DATA') return 'limited data';
  if (label === 'HIGH') return 'high confidence';
  if (label === 'MEDIUM') return 'medium confidence';
  return 'low confidence';
}

export function formatApproachingTelegramMessage(input: {
  event: Pick<EconomicNews, 'event' | 'importance' | 'forecast' | 'previous'>;
  localWhen: string;
  timezone: string;
  leadMin: number;
  outlook: PreReleaseOutlook;
}): string {
  const { event, localWhen, timezone, leadMin, outlook } = input;
  const headline = goldOutlookHeadline(outlook.goldDirection);
  const conf = confidenceLabelHuman(outlook.confidenceLabel);
  const consensus = [
    event.forecast ? `Fcst: ${event.forecast}` : null,
    event.previous ? `Prev: ${event.previous}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const sentiment =
    outlook.marketConfirmation !== 'Macro confirmation pending.'
      ? outlook.marketConfirmation
      : 'Macro tape unavailable — using calendar + history only.';

  const scenarioBlock = outlook.scenarios.map((line) => `• ${escapeHtml(line)}`).join('\n');

  return (
    `📅 High-impact news in ~${leadMin} min\n`
    + `<b>${escapeHtml(event.event)}</b>\n`
    + `${escapeHtml(localWhen)} (${escapeHtml(timezone)})\n`
    + `Impact: ${event.importance}`
    + (consensus ? `\n${escapeHtml(consensus)}` : '')
    + `\n\n🔮 <b>${headline}</b>\n`
    + `Score ${outlook.impactScore}/100 · ${outlook.impactStrength} · ${conf}\n`
    + `<i>${escapeHtml(outlook.fundamentalAnalysis)}</i>\n\n`
    + `📊 <b>Market sentiment (pre-news)</b>\n${escapeHtml(sentiment)}\n\n`
    + `⚖️ <b>If the print surprises</b>\n${scenarioBlock}\n\n`
    + `<i>Not financial advice — volatile window; confirm after release.</i>`
  );
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}