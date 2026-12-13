import { CallAnalysis } from './schemas/call-analysis.schema';
import type { LevelOutcome } from './journal-outcome.util';

export function isBadStoredStudy(analysis: CallAnalysis | Record<string, unknown>): boolean {
  const fs = (analysis.featuresSummary ?? {}) as { candleCount?: number; strategy_name?: string };
  const count = fs.candleCount ?? 0;
  if (count < 5) return true;
  const sd = (analysis.featuresSummary ?? {}) as { studyDetail?: unknown };
  if (!sd.studyDetail) return true;
  const outcome = (sd.studyDetail as { outcome?: { profit?: { summaryMr?: string } } })?.outcome;
  if (outcome && !outcome.profit?.summaryMr) return true;
  const m = (sd.studyDetail as { metrics?: { slRule?: string } })?.metrics;
  if (m && m.slRule !== 'close_through') return true;
  const en = String((analysis as CallAnalysis).reasonEn ?? '').toLowerCase();
  const mr = String((analysis as CallAnalysis).reasonMr ?? '').toLowerCase();
  if (en.includes('candles') && en.includes('empty')) return true;
  if (mr.includes('candles') && (mr.includes('रिकाम') || mr.includes('empty'))) return true;
  const tags = ((analysis as CallAnalysis).strategyTags ?? []) as string[];
  if (tags.some(t => /^undetermined$/i.test(t))) return true;
  if (/^undetermined$/i.test(fs.strategy_name ?? '')) return true;
  return false;
}

export function composeDetailedReasonMr(level: LevelOutcome): string {
  const tp = level.tpBasis;
  const lines = [
    `▸ Entry का: ${level.entryWhy.mr}`,
    `▸ SL का: ${level.slWhy.mr}`,
    tp.tp1 ? `▸ TP1 (${tp.tp1.price}): ${tp.tp1.basisMr}` : '',
    tp.tp2 ? `▸ TP2 (${tp.tp2.price}): ${tp.tp2.basisMr}` : '',
    tp.tp3 ? `▸ TP3 (${tp.tp3.price}): ${tp.tp3.basisMr}` : '',
    `▸ ${tp.noteMr}`,
    `▸ Target नंतर काय: ${level.outcome.whyMissedMr}`,
  ].filter(Boolean);
  return lines.join('\n');
}

export function composeDetailedReasonEn(level: LevelOutcome): string {
  const tp = level.tpBasis;
  const lines = [
    `Entry: ${level.entryWhy.en}`,
    `SL: ${level.slWhy.en}`,
    tp.tp1 ? `TP1: ${tp.tp1.basisEn}` : '',
    tp.tp2 ? `TP2: ${tp.tp2.basisEn}` : '',
    tp.tp3 ? `TP3: ${tp.tp3.basisEn}` : '',
    tp.noteEn,
    `After call: ${level.outcome.whyMissedEn}`,
  ].filter(Boolean);
  return lines.join(' ');
}

export function ruleBasedStudy(input: {
  symbol: string;
  side: string;
  entry: number;
  sl: number;
  candles: { c: number; h: number; l: number }[];
  level?: LevelOutcome;
}): Pick<CallAnalysis, 'strategyTags' | 'reasonEn' | 'reasonMr' | 'reasonHi' | 'featuresSummary'> {
  const last = input.candles[input.candles.length - 1];
  const prev = input.candles[Math.max(0, input.candles.length - 5)];
  const trend = last.c > prev.c ? 'up' : last.c < prev.c ? 'down' : 'flat';
  const buy = input.side.toUpperCase() === 'BUY';
  const aligned = (buy && trend === 'up') || (!buy && trend === 'down');

  const baseMr = `${input.candles.length} candles · ट्रेंड ${trend === 'up' ? 'वर' : trend === 'down' ? 'खाली' : 'फ्लॅट'} · ${input.side}.`;
  const detailMr = input.level ? composeDetailedReasonMr(input.level) : '';
  const detailEn = input.level ? composeDetailedReasonEn(input.level) : '';

  return {
    strategyTags: [aligned ? 'TREND_PULLBACK' : 'RANGE_MEAN_REVERSION'],
    reasonEn:
      detailEn ||
      `Study used ${input.candles.length} candles. Trend ${trend}. Entry ${input.entry}, SL ${input.sl}.`,
    reasonMr: detailMr ? `${baseMr}\n\n${detailMr}` : `${baseMr} Entry ${input.entry}, SL ${input.sl}.`,
    reasonHi: input.level
      ? `${baseMr} ${input.level.outcome.whyMissedHi}`
      : `${input.candles.length} candles · ${input.side}`,
    featuresSummary: {
      strategy_name: aligned ? 'TREND_PULLBACK' : 'RANGE_MEAN_REVERSION',
      confidence: 'low',
      candleCount: input.candles.length,
      trendBeforeCall: trend,
      studyDetail: input.level,
    },
  };
}