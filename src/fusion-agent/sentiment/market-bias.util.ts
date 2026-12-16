import { MarketPulseResult, SymbolFusionResult } from './fusion.service';

export type MarketBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export type MarketBiasWaitRow = {
  symbol: string;
  timeframe: string;
  finalScore: number;
  decision: string;
  pulseSummary: string;
};

export type MarketBiasActiveSignal = {
  symbol: string;
  timeframe: string;
  side: 'BUY' | 'SELL';
  finalScore: number;
};

export type MarketBiasClosestSignal = {
  symbol: string;
  timeframe: string;
  finalScore: number;
  neededSide: 'BUY' | 'SELL';
  /** Fusion score points until ±threshold. */
  pointsAway: number;
};

export interface MarketBiasSummary {
  bias: MarketBias;
  /** Score-only lean when no BUY/SELL alerts (fusion score average). */
  scoreLean: MarketBias;
  avgFinalScore: number;
  minScoreForAlert: number;
  label_en: string;
  label_mr: string;
  label_hi: string;
  /** What to do now — trading hygiene, not a signal. */
  action_en: string;
  action_mr: string;
  action_hi: string;
  closestToSignal?: MarketBiasClosestSignal;
  buyCount: number;
  sellCount: number;
  waitCount: number;
  marketPulse: string;
  evaluatedAt: string;
  waitRows?: MarketBiasWaitRow[];
  /** Symbol + timeframe pairs whose score is at BUY/SELL now (not necessarily new). */
  activeSignals?: MarketBiasActiveSignal[];
}

function scoreLeanFromAvg(avg: number): MarketBias {
  if (avg >= 2.5) return 'BULLISH';
  if (avg <= -2.5) return 'BEARISH';
  return 'NEUTRAL';
}

function waitRowsFrom(symbols: SymbolFusionResult[]): MarketBiasWaitRow[] {
  return symbols
    .filter(r => r.decision === 'WAIT')
    .map(r => ({
      symbol: r.symbol,
      timeframe: r.timeframe,
      finalScore: r.finalScore,
      decision: r.decision,
      pulseSummary: r.pulseSummary,
    }))
    .sort((a, b) => Math.abs(b.finalScore) - Math.abs(a.finalScore))
    .slice(0, 6);
}

export function closestWaitToAlert(
  symbols: SymbolFusionResult[],
  minScoreForAlert: number,
): MarketBiasClosestSignal | undefined {
  let best: MarketBiasClosestSignal | undefined;
  for (const r of symbols) {
    if (r.decision !== 'WAIT') continue;
    const dBuy = minScoreForAlert - r.finalScore;
    const dSell = r.finalScore + minScoreForAlert;
    const candidates: MarketBiasClosestSignal[] = [];
    if (dBuy > 0 && dBuy <= minScoreForAlert * 1.5) {
      candidates.push({
        symbol: r.symbol,
        timeframe: r.timeframe,
        finalScore: r.finalScore,
        neededSide: 'BUY',
        pointsAway: Math.round(dBuy * 10) / 10,
      });
    }
    if (dSell > 0 && dSell <= minScoreForAlert * 1.5) {
      candidates.push({
        symbol: r.symbol,
        timeframe: r.timeframe,
        finalScore: r.finalScore,
        neededSide: 'SELL',
        pointsAway: Math.round(dSell * 10) / 10,
      });
    }
    for (const c of candidates) {
      if (!best || c.pointsAway < best.pointsAway) best = c;
    }
  }
  return best;
}

function buildActionCopy(input: {
  bias: MarketBias;
  scoreLean: MarketBias;
  buyCount: number;
  sellCount: number;
  waitCount: number;
  minScoreForAlert: number;
  closest?: MarketBiasClosestSignal;
}): { action_en: string; action_mr: string; action_hi: string } {
  const { bias, scoreLean, buyCount, sellCount, closest, minScoreForAlert } = input;

  if (buyCount > 0 || sellCount > 0) {
    const dom = buyCount >= sellCount ? 'BUY' : 'SELL';
    return {
      action_en: `${dom} signal is active (not necessarily new) — use the entry/SL/TP from its own alert and do not chase if price has moved away. If BUY and SELL are mixed, use a smaller lot.`,
      action_mr: `${dom} सिग्नल चालू आहे (नवीन असेलच असं नाही) — Entry/SL/TP त्याच्या alert मध्ये पहा. भाव पुढे गेला असेल तर मागे धावू नका. BUY/SELL मिक्स असेल तर लहान lot.`,
      action_hi: `${dom} signal चालू है (नया होना ज़रूरी नहीं) — Entry/SL/TP उसके alert में देखें। भाव आगे निकल गया हो तो पीछा न करें। mix हो तो छोटा lot।`,
    };
  }

  if (closest && closest.pointsAway <= 1.5) {
    return {
      action_en: `Almost at threshold — watch ${closest.symbol} ${closest.timeframe} for ${closest.neededSide} (score ${closest.finalScore.toFixed(1)}, need ±${minScoreForAlert}). Avoid chasing; wait for official alert.`,
      action_mr: `लवकरच ${closest.neededSide} alert येऊ शकते — ${closest.symbol} ${closest.timeframe} लक्षात ठेवा (score ${closest.finalScore.toFixed(1)}). आत्ताच trade नको — अलर्ट थांबा.`,
      action_hi: `जल्द ${closest.neededSide} alert आ सकता है — ${closest.symbol} ${closest.timeframe} देखें। अभी trade नहीं — alert का इंतज़ार।`,
    };
  }

  if (closest) {
    const lean =
      closest.neededSide === 'BUY'
        ? scoreLean === 'BEARISH'
          ? 'mixed'
          : 'up'
        : scoreLean === 'BULLISH'
          ? 'mixed'
          : 'down';
    if (lean === 'mixed') {
      return {
        action_en: `No alert yet — bias mixed. Closest: ${closest.symbol} ${closest.timeframe} toward ${closest.neededSide} (${closest.pointsAway} pts). Stay flat or scalp with tight SL.`,
        action_mr: `अजून अलर्ट नाही — दिशा मिक्स. जवळ: ${closest.symbol} ${closest.timeframe} → ${closest.neededSide} (${closest.pointsAway} अंक). नवीन position टाळा किंवा खूप tight SL.`,
        action_hi: `अभी alert नहीं — mix। नज़दीक: ${closest.symbol} ${closest.timeframe} → ${closest.neededSide}। नई position न लें।`,
      };
    }
    return {
      action_en: `No BUY/SELL alert — lean ${scoreLean.toLowerCase()}. Closest setup: ${closest.symbol} ${closest.timeframe} ${closest.neededSide} in ~${closest.pointsAway} score pts. Check News/INTEL for event risk before entry.`,
      action_mr: `BUY/SELL अलर्ट नाही — बाजू ${scoreLean === 'BULLISH' ? 'वर' : scoreLean === 'BEARISH' ? 'खाली' : 'मध्ये'}. जवळचा setup: ${closest.symbol} ${closest.timeframe} ${closest.neededSide} (~${closest.pointsAway} अंक). Entry आधी News/INTEL मध्ये event risk पहा.`,
      action_hi: `BUY/SELL alert नहीं। करीब: ${closest.symbol} ${closest.timeframe} ${closest.neededSide}। Entry से पहले News/INTEL देखें।`,
    };
  }

  return {
    action_en: `No alert — all WAIT. Do not force trades; wait for fusion score ±${minScoreForAlert} or breaking news spike.`,
    action_mr: `अलर्ट नाही — सर्व WAIT. सक्तीने trade नका; fusion score ±${minScoreForAlert} किंवा मोठ्या news ची वाट पहा.`,
    action_hi: `कोई alert नहीं — सब WAIT। जबरदस्ती trade न करें।`,
  };
}

export function summarizeMarketBias(
  pulse: MarketPulseResult,
  minScoreForAlert = 7,
): MarketBiasSummary {
  const buyCount = pulse.symbols.filter(r => r.decision === 'BUY').length;
  const sellCount = pulse.symbols.filter(r => r.decision === 'SELL').length;
  const waitCount = pulse.symbols.filter(r => r.decision === 'WAIT').length;

  let bias: MarketBias = 'NEUTRAL';
  if (buyCount > sellCount) bias = 'BULLISH';
  else if (sellCount > buyCount) bias = 'BEARISH';

  const scores = pulse.symbols.map(s => s.finalScore);
  const avgFinalScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  const strongest = pulse.symbols.length
    ? pulse.symbols.reduce((a, b) => (Math.abs(b.finalScore) > Math.abs(a.finalScore) ? b : a))
    : undefined;
  const scoreLean =
    buyCount === 0 && sellCount === 0 && strongest
      ? scoreLeanFromAvg(strongest.finalScore)
      : scoreLeanFromAvg(avgFinalScore);

  let label_en =
    bias === 'BULLISH'
      ? 'Market bias: Bullish (more BUY signals)'
      : bias === 'BEARISH'
        ? 'Market bias: Bearish (more SELL signals)'
        : 'Market bias: Neutral / mixed (no clear direction)';

  let label_mr =
    bias === 'BULLISH'
      ? 'मार्केट: बुलिश — जास्त BUY सिग्नल'
      : bias === 'BEARISH'
        ? 'मार्केट: बेअरिश — जास्त SELL सिग्नल'
        : 'मार्केट: न्यूट्रल / मिक्स — स्पष्ट दिशा नाही';

  let label_hi =
    bias === 'BULLISH'
      ? 'मार्केट: बुलिश — ज़्यादा BUY सिग्नल'
      : bias === 'BEARISH'
        ? 'मार्केट: बेयरिश — ज़्यादा SELL सिग्नल'
        : 'मार्केट: न्यूट्रल / मिक्स — साफ दिशा नहीं';

  if (buyCount === 0 && sellCount === 0 && waitCount > 0) {
    const leanMr =
      scoreLean === 'BULLISH'
        ? 'स्कोअर थोडा वर (bullish lean)'
        : scoreLean === 'BEARISH'
          ? 'स्कोअर थोडा खाली (bearish lean)'
          : 'स्कोअर मध्येच (flat)';
    const leanEn =
      scoreLean === 'BULLISH'
        ? 'scores lean bullish'
        : scoreLean === 'BEARISH'
          ? 'scores lean bearish'
          : 'scores flat';
    label_mr = `ट्रेड अलर्ट नाही — सर्व WAIT. सरासरी स्कोअर ${avgFinalScore.toFixed(1)} (अलर्टासाठी ±${minScoreForAlert} लागते). ${leanMr}.`;
    label_en = `No trade alert — all WAIT. Avg score ${avgFinalScore.toFixed(1)} (need ±${minScoreForAlert} for BUY/SELL). ${leanEn}.`;
    label_hi = `कोई trade alert नहीं — सब WAIT. औसत score ${avgFinalScore.toFixed(1)} (alert के लिए ±${minScoreForAlert}).`;
  }

  const marketPulse =
    pulse.marketPulse ||
    (bias === 'BULLISH'
      ? 'Risk-on bias (more bullish signals)'
      : bias === 'BEARISH'
        ? 'Risk-off bias (more bearish signals)'
        : 'Mixed / neutral market pulse');

  const closestToSignal = closestWaitToAlert(pulse.symbols, minScoreForAlert);
  const { action_en, action_mr, action_hi } = buildActionCopy({
    bias,
    scoreLean,
    buyCount,
    sellCount,
    waitCount,
    minScoreForAlert,
    closest: closestToSignal,
  });

  return {
    bias,
    scoreLean,
    avgFinalScore,
    minScoreForAlert,
    label_en,
    label_mr,
    label_hi,
    action_en,
    action_mr,
    action_hi,
    closestToSignal,
    buyCount,
    sellCount,
    waitCount,
    marketPulse,
    evaluatedAt: pulse.evaluatedAt,
    waitRows: waitRowsFrom(pulse.symbols),
    activeSignals: pulse.symbols.flatMap((r) =>
      r.decision === 'WAIT'
        ? []
        : [{ symbol: r.symbol, timeframe: r.timeframe, side: r.decision, finalScore: r.finalScore }],
    ),
  };
}