export type EventRiskLevel = 'normal' | 'elevated' | 'extreme';
export type DirectionLean = 'BUY' | 'SELL' | 'NEUTRAL';
export type TradeCautionMode = 'trade_ok' | 'wait';

export type CalendarEventLite = {
  title: string;
  impact: string;
  eventAt: Date;
  minutesUntil: number;
};

export type NewsHeadlineLite = {
  sentiment: number;
  impactScore: number;
  minutesAgo?: number;
};

export function weightedNewsSentiment(rows: NewsHeadlineLite[]): number {
  if (!rows.length) return 0;
  let sum = 0;
  let w = 0;
  for (const r of rows) {
    const age = r.minutesAgo ?? 60;
    const freshness = age <= 30 ? 1 : age <= 90 ? 0.65 : 0.35;
    const impactW = 0.35 + Math.min(1, (r.impactScore ?? 0) / 100) * 0.65;
    const rowW = freshness * impactW;
    sum += r.sentiment * rowW;
    w += rowW;
  }
  return w ? sum / w : 0;
}

export function eventRiskFromCalendar(events: CalendarEventLite[]): EventRiskLevel {
  if (!events.length) return 'normal';
  let extreme = false;
  let elevated = false;
  for (const ev of events) {
    const impact = (ev.impact || 'low').toLowerCase();
    const m = ev.minutesUntil;
    const inLiveWindow = m >= -25 && m <= 20;
    if (impact === 'high' && (m <= 30 || inLiveWindow)) extreme = true;
    else if (impact === 'high' && m <= 90) elevated = true;
    else if (impact === 'medium' && (m <= 20 || inLiveWindow)) elevated = true;
  }
  if (extreme) return 'extreme';
  if (elevated) return 'elevated';
  return 'normal';
}

export function directionLeanFromSentiment(avg: number): DirectionLean {
  if (avg >= 10) return 'BUY';
  if (avg <= -10) return 'SELL';
  return 'NEUTRAL';
}

export function atrMultiplierForRisk(risk: EventRiskLevel): number {
  if (risk === 'extreme') return 2.4;
  if (risk === 'elevated') return 1.7;
  return 1.15;
}

export function computeIntelCautionBands(
  price: number,
  atr: number,
  risk: EventRiskLevel,
): { rangeLow: number; rangeHigh: number; stretchLow: number; stretchHigh: number } {
  const m = atrMultiplierForRisk(risk);
  const stretch = m * 1.55;
  return {
    rangeLow: price - atr * m,
    rangeHigh: price + atr * m,
    stretchLow: price - atr * stretch,
    stretchHigh: price + atr * stretch,
  };
}

export function tradeCautionMode(
  risk: EventRiskLevel,
  lean: DirectionLean,
): TradeCautionMode {
  if (risk === 'extreme') return 'wait';
  if (risk === 'elevated' && lean === 'NEUTRAL') return 'wait';
  return 'trade_ok';
}

export function buildIntelCautionCopy(input: {
  symbol: string;
  lean: DirectionLean;
  risk: EventRiskLevel;
  mode: TradeCautionMode;
  avgSentiment: number;
  priceLabel: string;
  rangeLowLabel: string;
  rangeHighLabel: string;
  stretchLowLabel: string;
  stretchHighLabel: string;
  nearestHighTitle?: string;
  nearestHighMin?: number;
}): { label_en: string; label_mr: string; label_hi: string } {
  const dirEn =
    input.lean === 'BUY' ? 'upward (BUY lean)' : input.lean === 'SELL' ? 'downward (SELL lean)' : 'unclear / mixed';
  const dirMr =
    input.lean === 'BUY' ? 'वरची बाजू (BUY lean)' : input.lean === 'SELL' ? 'खालची बाजू (SELL lean)' : 'मिक्स / स्पष्ट नाही';
  const dirHi =
    input.lean === 'BUY' ? 'ऊपर (BUY lean)' : input.lean === 'SELL' ? 'नीचे (SELL lean)' : 'मिक्स / साफ नहीं';

  const riskEn =
    input.risk === 'extreme'
      ? 'High volatility window — avoid new entries until price settles.'
      : input.risk === 'elevated'
        ? 'Elevated risk — use tight SL and smaller size.'
        : 'Normal news risk — still confirm with chart.';

  const riskMr =
    input.risk === 'extreme'
      ? 'जास्त volatility — event संपेपर्यंत नवीन entry टाळा.'
      : input.risk === 'elevated'
        ? 'जोखीम जास्त — छोटा lot, tight SL.'
        : 'सामान्य — तरीही chart पुष्टी करा.';

  const riskHi =
    input.risk === 'extreme'
      ? 'ज़्यादा volatility — event खत्म होने तक नई entry न लें।'
      : input.risk === 'elevated'
        ? 'जोखिम बढ़ी — छोटा lot, tight SL।'
        : 'सामान्य — फिर भी chart से पुष्टि करें।';

  const evt =
    input.nearestHighTitle != null && input.nearestHighMin != null
      ? ` Next high: ${input.nearestHighTitle} (${input.nearestHighMin}m).`
      : '';
  const evtMr =
    input.nearestHighTitle != null && input.nearestHighMin != null
      ? ` पुढचा high: ${input.nearestHighTitle} (${input.nearestHighMin}m).`
      : '';

  const moveEn =
    input.lean === 'SELL'
      ? `If ${input.symbol} breaks below ${input.rangeLowLabel}, stretch toward ${input.stretchLowLabel} is possible.`
      : input.lean === 'BUY'
        ? `If ${input.symbol} breaks above ${input.rangeHighLabel}, stretch toward ${input.stretchHighLabel} is possible.`
        : `Range watch: ${input.rangeLowLabel} – ${input.rangeHighLabel} around spot ${input.priceLabel}.`;

  const moveMr =
    input.lean === 'SELL'
      ? `${input.rangeLowLabel} खाली break झाला तर ${input.stretchLowLabel} पर्यंत खाली जाऊ शकते.`
      : input.lean === 'BUY'
        ? `${input.rangeHighLabel} वर break झाला तर ${input.stretchHighLabel} पर्यंत वर जाऊ शकते.`
        : `Range: ${input.rangeLowLabel} – ${input.rangeHighLabel} (आत्ता ~${input.priceLabel}).`;

  const waitEn =
    input.mode === 'wait' ? ' Suggested mode: WAIT (caution).' : ' Suggested mode: cautious trade only if chart agrees.';
  const waitMr =
    input.mode === 'wait' ? ' सूचना: WAIT — सावध राहा.' : ' सूचना: chart जुळला तरच trade.';

  return {
    label_en: `${input.symbol} news lean ${dirEn} (sentiment ${input.avgSentiment.toFixed(0)}). ${riskEn}${evt} ${moveEn}${waitEn}`,
    label_mr: `${input.symbol}: ${dirMr} (sentiment ${input.avgSentiment.toFixed(0)}). ${riskMr}${evtMr} ${moveMr}${waitMr}`,
    label_hi: `${input.symbol}: ${dirHi} (sentiment ${input.avgSentiment.toFixed(0)}). ${riskHi} ${moveEn}${waitEn}`,
  };
}