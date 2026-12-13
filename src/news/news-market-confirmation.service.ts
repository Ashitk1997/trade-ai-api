import { Injectable } from '@nestjs/common';
import type { ImpactBias } from './news-impact.types';
import { NewsMacroBarsService } from './news-macro-bars.service';

export type MarketConfirmation = {
  dxy?: { bias: ImpactBias; score: number; note: string };
  yield10y?: { bias: ImpactBias; score: number; note: string };
  xauusd?: { bias: ImpactBias; score: number; note: string };
  priceAtRelease?: number;
  priceAfter5m?: number;
  priceAfter15m?: number;
  priceAfter30m?: number;
  maxFavorableMove?: number;
  maxAdverseMove?: number;
};

@Injectable()
export class NewsMarketConfirmationService {
  constructor(private readonly macro: NewsMacroBarsService) {}

  /** Short-horizon macro tape before release (gold-linked biases). */
  async preReleaseSentiment(lookbackHours = 4): Promise<MarketConfirmation> {
    const period2 = Math.floor(Date.now() / 1000);
    const period1 = period2 - Math.max(1, lookbackHours) * 3600;
    const [xau15, dxy15, tnx15] = await Promise.all([
      this.macro.loadBars('GC=F', '15m', period1, period2),
      this.macro.loadBars('DX-Y.NYB', '15m', period1, period2),
      this.macro.loadBars('^TNX', '15m', period1, period2),
    ]);
    const xau = trendBiasForGold(xau15, 'XAUUSD', lookbackHours);
    const dxy = trendBiasForGold(dxy15, 'DXY', lookbackHours, true);
    const yield10y = trendBiasForGold(tnx15, 'US 10Y', lookbackHours, true);
    return {
      ...(dxy ? { dxy } : {}),
      ...(yield10y ? { yield10y } : {}),
      ...(xau ? { xauusd: xau } : {}),
    };
  }

  async confirmAfterRelease(releaseUtc: Date, minAgeMinutes = 5): Promise<MarketConfirmation> {
    const now = Date.now();
    const releaseMs = releaseUtc.getTime();
    if (now < releaseMs + minAgeMinutes * 60_000) {
      return {};
    }

    const period1 = Math.floor(releaseMs / 1000) - 30 * 60;
    const period2 = Math.floor(releaseMs / 1000) + 50 * 60;

    const [xau5, dxy5, tnx5] = await Promise.all([
      this.macro.loadBars('GC=F', '5m', period1, period2),
      this.macro.loadBars('DX-Y.NYB', '5m', period1, period2),
      this.macro.loadBars('^TNX', '5m', period1, period2),
    ]);

    const releaseSec = Math.floor(releaseMs / 1000);
    const xau = reactionFromBars(xau5, releaseSec, 'XAUUSD');
    const dxy = reactionFromBars(dxy5, releaseSec, 'DXY');
    const yield10y = reactionFromBars(tnx5, releaseSec, 'US 10Y');

    return {
      ...(dxy ? { dxy: dxy.reaction } : {}),
      ...(yield10y ? { yield10y: yield10y.reaction } : {}),
      ...(xau
        ? {
          xauusd: xau.reaction,
          priceAtRelease: xau.atRelease,
          priceAfter5m: xau.after5m,
          priceAfter15m: xau.after15m,
          priceAfter30m: xau.after30m,
          maxFavorableMove: xau.maxFavorableMove,
          maxAdverseMove: xau.maxAdverseMove,
        }
        : {}),
    };
  }
}

function reactionFromBars(
  bars: Array<{ time: number; close: number }>,
  releaseSec: number,
  label: string,
): {
  reaction: { bias: ImpactBias; score: number; note: string };
  atRelease?: number;
  after5m?: number;
  after15m?: number;
  after30m?: number;
  maxFavorableMove?: number;
  maxAdverseMove?: number;
} | null {
  if (!bars.length) return null;
  const atRelease = closestBar(bars, releaseSec)?.close;
  const after5m = closestBar(bars, releaseSec + 5 * 60)?.close;
  const after15m = closestBar(bars, releaseSec + 15 * 60)?.close;
  const after30m = closestBar(bars, releaseSec + 30 * 60)?.close;
  if (atRelease === undefined || after5m === undefined) return null;
  const windowBars = bars.filter((b) => b.time >= releaseSec - 60 && b.time <= releaseSec + 32 * 60);
  let maxFavorableMove = 0;
  let maxAdverseMove = 0;
  for (const bar of windowBars) {
    const up = bar.close - atRelease;
    const down = atRelease - bar.close;
    if (up > maxFavorableMove) maxFavorableMove = up;
    if (down > maxAdverseMove) maxAdverseMove = down;
  }

  const pct5 = ((after5m - atRelease) / atRelease) * 100;
  const pct15 = after15m !== undefined ? ((after15m - atRelease) / atRelease) * 100 : pct5;
  const ref = label === 'XAUUSD' ? pct5 : pct5;
  const bias: ImpactBias = ref > 0.02 ? 'BULLISH' : ref < -0.02 ? 'BEARISH' : 'NEUTRAL';
  const goldBias: ImpactBias =
    label === 'DXY' || label === 'US 10Y'
      ? bias === 'BULLISH'
        ? 'BEARISH'
        : bias === 'BEARISH'
          ? 'BULLISH'
          : 'NEUTRAL'
      : bias;
  const score = Math.min(100, Math.round(Math.abs(ref) * 800 + 15));
  const note = `${label} ${ref >= 0 ? '+' : ''}${ref.toFixed(3)}% (5m closed); 15m ${pct15 >= 0 ? '+' : ''}${pct15.toFixed(3)}%.`;
  return {
    reaction: { bias: goldBias, score, note },
    atRelease,
    after5m,
    after15m,
    after30m,
    maxFavorableMove: label === 'XAUUSD' ? maxFavorableMove : undefined,
    maxAdverseMove: label === 'XAUUSD' ? maxAdverseMove : undefined,
  };
}

function closestBar(bars: Array<{ time: number; close: number }>, targetSec: number) {
  let best = bars[0];
  let bestDelta = Math.abs(best.time - targetSec);
  for (const bar of bars) {
    const d = Math.abs(bar.time - targetSec);
    if (d < bestDelta) {
      best = bar;
      bestDelta = d;
    }
  }
  return bestDelta <= 10 * 60 ? best : undefined;
}

function trendBiasForGold(
  bars: Array<{ time: number; close: number }>,
  label: string,
  lookbackHours: number,
  invertForGold = false,
): { bias: ImpactBias; score: number; note: string } | null {
  if (bars.length < 3) return null;
  const anchor = bars[Math.max(0, bars.length - Math.min(8, bars.length))].close;
  const last = bars[bars.length - 1].close;
  if (!Number.isFinite(anchor) || !Number.isFinite(last) || anchor === 0) return null;
  const pct = ((last - anchor) / anchor) * 100;
  let tapeBias: ImpactBias = 'NEUTRAL';
  if (pct > 0.04) tapeBias = 'BULLISH';
  else if (pct < -0.04) tapeBias = 'BEARISH';
  const bias: ImpactBias =
    invertForGold
      ? tapeBias === 'BULLISH'
        ? 'BEARISH'
        : tapeBias === 'BEARISH'
          ? 'BULLISH'
          : 'NEUTRAL'
      : tapeBias;
  const score = Math.min(100, Math.round(Math.abs(pct) * 350 + 18));
  const note = `${label} ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}% (${lookbackHours}h trend).`;
  return { bias, score, note };
}