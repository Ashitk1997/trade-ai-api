export type CandleLike = { time?: Date | string; o: number; h: number; l: number; c: number };

export type LevelOutcome = {
  entryWhy: { en: string; mr: string; hi: string };
  slWhy: { en: string; mr: string; hi: string };
  tpBasis: {
    tp1?: { price?: number; rMultiple: number; basisEn: string; basisMr: string };
    tp2?: { price?: number; rMultiple: number; basisEn: string; basisMr: string };
    tp3?: { price?: number; rMultiple: number; basisEn: string; basisMr: string };
    riskPoints: number;
    noteEn: string;
    noteMr: string;
  };
  outcome: {
    tp1Hit: boolean;
    tp2Hit: boolean;
    tp3Hit: boolean;
    slHit: boolean;
    firstEvent?: 'TP1' | 'TP2' | 'TP3' | 'SL' | 'NONE';
    whyMissedEn: string;
    whyMissedMr: string;
    whyMissedHi: string;
    maxFavorablePoints?: number;
    maxAdversePoints?: number;
    profit?: {
      tp1Pts?: number;
      tp2Pts?: number;
      tp3Pts?: number;
      bestHitPts?: number;
      maxHighPts?: number;
      returnFromHighPts?: number;
      closeAfterPeakPts?: number;
      slLossPts?: number;
      summaryEn?: string;
      summaryMr?: string;
    };
  };
  metrics: Record<string, number | string | boolean>;
};

function fmt(n: number, digits = 2): string {
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
}

export function buildLevelOutcome(input: {
  symbol: string;
  side: string;
  entry: number;
  sl: number;
  tp1?: number;
  tp2?: number;
  tp3?: number;
  callAt: Date;
  beforeCall: CandleLike[];
  afterCall: CandleLike[];
  declaredOutcome?: string;
}): LevelOutcome {
  const buy = input.side.toUpperCase() === 'BUY';
  const risk = Math.abs(input.entry - input.sl);
  const riskPct = input.entry ? (risk / input.entry) * 100 : 0;

  const callMs = input.callAt.getTime();
  const near = [...input.beforeCall]
    .filter(c => c.time != null)
    .sort((a, b) => Math.abs(new Date(a.time!).getTime() - callMs) - Math.abs(new Date(b.time!).getTime() - callMs));
  const ref = near[0] ?? input.beforeCall[input.beforeCall.length - 1];
  const refClose = ref?.c;
  const refHigh = ref?.h;
  const refLow = ref?.l;

  const entryWhyEn =
    refClose != null
      ? `Entry ${fmt(input.entry)} vs candle at call (close ${fmt(refClose)}, high ${fmt(refHigh!)}, low ${fmt(refLow!)}). Likely limit/market at structure or signal price — compare with close for slippage.`
      : `Entry ${fmt(input.entry)} logged on the call; no candle exactly at call time.`;
  const entryWhyMr =
    refClose != null
      ? `Entry ${fmt(input.entry)} — कॉल वेळीचा candle close ${fmt(refClose)}. signal/structure प्राइस किंवा थोडा slippage असू शकतो.`
      : `Entry ${fmt(input.entry)} journal मध्ये आहे; कॉल वेळीचा candle निश्चित नाही.`;

  const slWhyEn = buy
    ? `SL ${fmt(input.sl)} is ${fmt(risk)} points (${fmt(riskPct, 2)}%) below entry — invalidation if price breaks down through this level.`
    : `SL ${fmt(input.sl)} is ${fmt(risk)} points above entry — invalidation if price breaks up.`;
  const slWhyMr = buy
    ? `SL ${fmt(input.sl)} — entry पेक्षा ${fmt(risk)} points खाली. या पुढे खाली गेल्यास BUY ची कल्पना चुकीची.`
    : `SL ${fmt(input.sl)} — entry पेक्षा ${fmt(risk)} points वर. वर गेल्यास SELL invalid.`;

  const tpNoteEn =
    'TP levels use fixed R-multiples of risk (distance entry→SL): TP1 = 1R, TP2 = 2R, TP3 = 3R when set that way in journal/alerts.';
  const tpNoteMr =
    'TP = entry→SL अंतर (1R) वर आधारित: TP1=1R, TP2=2R, TP3=3R (journal मध्ये ज्या प्राइस आहेत त्या तपासा).';

  const inferR = (tp?: number): number => {
    if (tp == null || risk < 1e-9) return 0;
    const move = buy ? tp - input.entry : input.entry - tp;
    return Math.round((move / risk) * 10) / 10;
  };

  const tpBasis = {
    riskPoints: risk,
    noteEn: tpNoteEn,
    noteMr: tpNoteMr,
    tp1: input.tp1 != null
      ? {
          price: input.tp1,
          rMultiple: inferR(input.tp1) || 1,
          basisEn: `TP1 ${fmt(input.tp1)} ≈ ${inferR(input.tp1) || 1}R profit target.`,
          basisMr: `TP1 ${fmt(input.tp1)} ≈ ${inferR(input.tp1) || 1}R (entry-SL अंतराच्या पट).`,
        }
      : undefined,
    tp2: input.tp2 != null
      ? {
          price: input.tp2,
          rMultiple: inferR(input.tp2) || 2,
          basisEn: `TP2 ${fmt(input.tp2)} ≈ ${inferR(input.tp2) || 2}R.`,
          basisMr: `TP2 ${fmt(input.tp2)} ≈ ${inferR(input.tp2) || 2}R.`,
        }
      : undefined,
    tp3: input.tp3 != null
      ? {
          price: input.tp3,
          rMultiple: inferR(input.tp3) || 3,
          basisEn: `TP3 ${fmt(input.tp3)} ≈ ${inferR(input.tp3) || 3}R.`,
          basisMr: `TP3 ${fmt(input.tp3)} ≈ ${inferR(input.tp3) || 3}R.`,
        }
      : undefined,
  };

  let tp1Hit = false;
  let tp2Hit = false;
  let tp3Hit = false;
  let slHit = false;
  let slWickOnly = false;
  let firstEvent: LevelOutcome['outcome']['firstEvent'] = 'NONE';
  let maxFav = 0;
  let maxAdv = 0;

  const slCloseHit = (c: CandleLike): boolean => {
    if (input.sl == null) return false;
    return buy ? c.c <= input.sl : c.c >= input.sl;
  };
  const slWickTouch = (c: CandleLike): boolean => {
    if (input.sl == null) return false;
    return buy ? c.l <= input.sl : c.h >= input.sl;
  };

  for (let i = 0; i < input.afterCall.length; i++) {
    const c = input.afterCall[i];
    let barTp = false;
    if (buy) {
      maxFav = Math.max(maxFav, c.h - input.entry);
      maxAdv = Math.max(maxAdv, input.entry - c.l);
      // TP first (wick on high) — scalp targets
      if (!tp1Hit && input.tp1 != null && c.h >= input.tp1) {
        tp1Hit = true;
        barTp = true;
        if (firstEvent === 'NONE') firstEvent = 'TP1';
      }
      if (!tp2Hit && input.tp2 != null && c.h >= input.tp2) {
        tp2Hit = true;
        barTp = true;
        if (firstEvent === 'NONE') firstEvent = 'TP2';
      }
      if (!tp3Hit && input.tp3 != null && c.h >= input.tp3) {
        tp3Hit = true;
        barTp = true;
        if (firstEvent === 'NONE') firstEvent = 'TP3';
      }
      // SL = candle *close* through level (not wick alone)
      if (!slHit && !barTp && slCloseHit(c)) {
        slHit = true;
        if (firstEvent === 'NONE') firstEvent = 'SL';
      } else if (!slHit && slWickTouch(c)) {
        slWickOnly = true;
      }
    } else {
      maxFav = Math.max(maxFav, input.entry - c.l);
      maxAdv = Math.max(maxAdv, c.h - input.entry);
      if (!tp1Hit && input.tp1 != null && c.l <= input.tp1) {
        tp1Hit = true;
        barTp = true;
        if (firstEvent === 'NONE') firstEvent = 'TP1';
      }
      if (!tp2Hit && input.tp2 != null && c.l <= input.tp2) {
        tp2Hit = true;
        barTp = true;
        if (firstEvent === 'NONE') firstEvent = 'TP2';
      }
      if (!tp3Hit && input.tp3 != null && c.l <= input.tp3) {
        tp3Hit = true;
        barTp = true;
        if (firstEvent === 'NONE') firstEvent = 'TP3';
      }
      if (!slHit && !barTp && slCloseHit(c)) {
        slHit = true;
        if (firstEvent === 'NONE') firstEvent = 'SL';
      } else if (!slHit && slWickTouch(c)) {
        slWickOnly = true;
      }
    }
  }

  if (tp1Hit && tp2Hit && tp3Hit) {
    slHit = false;
    firstEvent = 'TP3';
  } else if (tp3Hit && !slHit) {
    firstEvent = 'TP3';
  } else if (tp2Hit && !slHit && firstEvent === 'NONE') {
    firstEvent = 'TP2';
  } else if (tp1Hit && !slHit && firstEvent === 'NONE') {
    firstEvent = 'TP1';
  }

  // Scalp: first meaningful event was TP → do not mark SL unless SL was first on timeline
  if (firstEvent === 'TP1' || firstEvent === 'TP2' || firstEvent === 'TP3') {
    slHit = false;
  }

  const declared = (input.declaredOutcome || '').toUpperCase();
  if (declared) {
    if (/TP\s*3|TP3|TARGET\s*3|ALL\s*TP/i.test(declared)) {
      tp1Hit = tp2Hit = tp3Hit = true;
      slHit = false;
      firstEvent = 'TP3';
    } else if (/TP\s*2|TP2/i.test(declared)) {
      tp1Hit = tp2Hit = true;
      slHit = false;
      firstEvent = 'TP2';
    } else if (/TP\s*1|TP1/i.test(declared)) {
      tp1Hit = true;
      slHit = false;
      firstEvent = 'TP1';
    } else if (/SL|STOP|LOSS/i.test(declared)) {
      slHit = true;
      firstEvent = 'SL';
    }
  }

  const anyTp = tp1Hit || tp2Hit || tp3Hit;

  if (slHit && input.sl != null && input.afterCall.length) {
    const maxClose = Math.max(...input.afterCall.map(c => c.c));
    const minClose = Math.min(...input.afterCall.map(c => c.c));
    if (buy && minClose > input.sl) slHit = false;
    if (!buy && maxClose < input.sl) slHit = false;
    if (!slHit && firstEvent === 'SL') {
      firstEvent = tp3Hit ? 'TP3' : tp2Hit ? 'TP2' : tp1Hit ? 'TP1' : 'NONE';
    }
  }

  const profitPts = (target?: number) => {
    if (target == null) return undefined;
    return buy ? target - input.entry : input.entry - target;
  };
  const tp1Pts = tp1Hit ? profitPts(input.tp1) : undefined;
  const tp2Pts = tp2Hit ? profitPts(input.tp2) : undefined;
  const tp3Pts = tp3Hit ? profitPts(input.tp3) : undefined;
  const bestHitPts = tp3Pts ?? tp2Pts ?? tp1Pts;

  let peakBarIdx = 0;
  let peakHigh = buy ? input.entry : input.entry;
  let peakLow = buy ? input.entry : input.entry;
  for (let i = 0; i < input.afterCall.length; i++) {
    const c = input.afterCall[i];
    if (buy && c.h >= peakHigh) {
      peakHigh = c.h;
      peakBarIdx = i;
    }
    if (!buy && c.l <= peakLow) {
      peakLow = c.l;
      peakBarIdx = i;
    }
  }
  const maxHighPts = buy ? peakHigh - input.entry : input.entry - peakLow;
  let returnFromHighPts = 0;
  let closeAfterPeakPts = maxHighPts;
  if (input.afterCall.length > peakBarIdx) {
    const tail = input.afterCall.slice(peakBarIdx);
    const last = tail[tail.length - 1];
    if (buy) {
      const minLowAfter = Math.min(...tail.map(c => c.l));
      returnFromHighPts = Math.max(0, peakHigh - minLowAfter);
      closeAfterPeakPts = last.c - input.entry;
    } else {
      const maxHighAfter = Math.max(...tail.map(c => c.h));
      returnFromHighPts = Math.max(0, maxHighAfter - peakLow);
      closeAfterPeakPts = input.entry - last.c;
    }
  }

  const profitSummaryEn =
    anyTp || maxHighPts > 0
      ? [
          tp1Pts != null ? `TP1: +${fmt(tp1Pts)} pts` : null,
          tp2Pts != null ? `TP2: +${fmt(tp2Pts)} pts` : null,
          tp3Pts != null ? `TP3: +${fmt(tp3Pts)} pts` : null,
          bestHitPts != null ? `Best target: +${fmt(bestHitPts)} pts total` : null,
          `Max high: +${fmt(maxHighPts)} pts`,
          returnFromHighPts > 0.01
            ? `Returned ~${fmt(returnFromHighPts)} pts from the high (pullback)`
            : null,
          `Profit at last bar close vs entry: +${fmt(closeAfterPeakPts)} pts`,
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined;

  const profitSummaryMr =
    anyTp || maxHighPts > 0
      ? [
          tp1Pts != null ? `TP1: +${fmt(tp1Pts)} pts` : null,
          tp2Pts != null ? `TP2: +${fmt(tp2Pts)} pts` : null,
          tp3Pts != null ? `TP3: +${fmt(tp3Pts)} pts` : null,
          bestHitPts != null ? `एकूण (सर्वात वरचा TP): +${fmt(bestHitPts)} pts` : null,
          `सर्वोच्च high: +${fmt(maxHighPts)} pts`,
          returnFromHighPts > 0.01
            ? `High वरून ~${fmt(returnFromHighPts)} pts परत घेतले (pullback / return)`
            : null,
          `शेवटच्या candle close: +${fmt(closeAfterPeakPts)} pts vs entry`,
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined;

  const slLossPts = slHit ? (buy ? input.sl - input.entry : input.entry - input.sl) : undefined;
  let profitSummaryEnFinal = profitSummaryEn;
  let profitSummaryMrFinal = profitSummaryMr;
  if (slHit && slLossPts != null) {
    const lossEn = `SL loss: ${fmt(slLossPts)} pts`;
    const lossMr = `SL: ${fmt(slLossPts)} pts (नुकसान)`;
    if (!anyTp) {
      profitSummaryEnFinal = lossEn;
      profitSummaryMrFinal = lossMr;
    } else {
      profitSummaryEnFinal = [lossEn, profitSummaryEn].filter(Boolean).join(' · ');
      profitSummaryMrFinal = [lossMr, profitSummaryMr].filter(Boolean).join(' · ');
    }
  }

  let whyMissedEn = '';
  let whyMissedMr = '';
  let whyMissedHi = '';

  if (tp1Hit && tp2Hit && tp3Hit) {
    whyMissedEn = `All three targets touched on ${input.afterCall.length} bars. ${profitSummaryEn ?? ''}`;
    whyMissedMr = `तीनही TP hit. ${profitSummaryMr ?? ''}`;
    whyMissedHi = `तीनों TP hit. ${profitSummaryEn ?? ''}`;
  } else if (slHit && !anyTp) {
    whyMissedEn = `Stop: candle closed through SL ${fmt(input.sl)} (max adverse wick ~${fmt(maxAdv)} pts).`;
    whyMissedMr = `SL लागला — candle close ${fmt(input.sl)} ला (wick ~${fmt(maxAdv)} pts).`;
    whyMissedHi = `SL close hit, ~${fmt(maxAdv)} pts adverse.`;
  } else if (!anyTp && !slHit && slWickOnly) {
    whyMissedEn = `Wick touched SL but close held — not counted as stop. No TP in window. Max favorable ~${fmt(maxFav)} pts.`;
    whyMissedMr = `SL वर wick गेली पण close धरला — SL मानलाच नाही. TP yet नाही. चांगले ~${fmt(maxFav)} pts.`;
    whyMissedHi = `Wick SL only, no TP.`;
  } else if (!anyTp && !slHit) {
    whyMissedEn = `No TP/SL touch in ${input.afterCall.length} bars after call. Best move ~${fmt(maxFav)} pts favorable — not enough to reach TP1${input.tp1 != null ? ` (${fmt(input.tp1)})` : ''}. Likely range/chop or weak follow-through.`;
    whyMissedMr = `${input.afterCall.length} candles नंतरही TP1/SL touch नाही. फक्त ~${fmt(maxFav)} pts चांगले गेले — TP1${input.tp1 != null ? ` (${fmt(input.tp1)})` : ''} पोहोचले नाही. Range किंवा momentum कमी.`;
    whyMissedHi = `${input.afterCall.length} bars में TP/SL नहीं; अधिकतम ~${fmt(maxFav)} pts — TP1 तक नहीं।`;
  } else {
    whyMissedEn = `Outcome: ${firstEvent}${tp2Hit ? ', TP2' : ''}${tp3Hit ? ', TP3' : ''}. ${profitSummaryEn ?? ''}`;
    whyMissedMr = `निकाल: ${firstEvent}. ${profitSummaryMr ?? ''}`;
    whyMissedHi = `परिणाम: ${firstEvent}.`;
  }

  return {
    entryWhy: { en: entryWhyEn, mr: entryWhyMr, hi: entryWhyMr },
    slWhy: { en: slWhyEn, mr: slWhyMr, hi: slWhyEn },
    tpBasis,
    outcome: {
      tp1Hit,
      tp2Hit,
      tp3Hit,
      slHit,
      firstEvent,
      whyMissedEn,
      whyMissedMr,
      whyMissedHi,
      maxFavorablePoints: maxFav,
      maxAdversePoints: maxAdv,
      profit: {
        tp1Pts,
        tp2Pts,
        tp3Pts,
        bestHitPts,
        maxHighPts,
        returnFromHighPts,
        closeAfterPeakPts,
        slLossPts,
        summaryEn: profitSummaryEnFinal,
        summaryMr: profitSummaryMrFinal,
      },
    },
    metrics: {
      riskPoints: risk,
      afterBars: input.afterCall.length,
      tp1Hit,
      tp2Hit,
      tp3Hit,
      slHit,
      slWickOnly,
      slRule: 'close_through',
    },
  };
}