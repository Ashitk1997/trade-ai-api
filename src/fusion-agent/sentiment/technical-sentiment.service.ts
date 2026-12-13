import { Injectable } from '@nestjs/common';
import { MarketDataService } from '../market-data/market-data.service';
import { defaultTimeframes } from '../common/config.helpers';
import { ConfigService } from '@nestjs/config';
import { technicalBiasFromCandles, technicalBiasFromCloses } from '../common/indicators';

@Injectable()
export class TechnicalSentimentService {
  constructor(
    private readonly market: MarketDataService,
    private readonly config: ConfigService,
  ) {}

  /** Returns -50..+50 per symbol aggregated across configured timeframes */
  async scoreSymbol(symbol: string): Promise<{ score: number; perTf: Record<string, number> }> {
    const timeframes = defaultTimeframes(this.config);
    const perTf: Record<string, number> = {};
    const weights: Record<string, number> = { '5m': 1, '15m': 1.2, '30m': 1.3, '1h': 1.5, '4h': 2 };
    let weighted = 0;
    let wSum = 0;
    for (const tf of timeframes) {
      const candles = await this.market.getClosesForAnalysis(symbol, tf, 60);
      const closes = candles.map(c => c.close);
      const bias = technicalBiasFromCloses(closes);
      perTf[tf] = bias;
      const w = weights[tf] ?? 1;
      weighted += bias * w;
      wSum += w;
    }
    const score = wSum ? weighted / wSum : 0;
    return { score, perTf };
  }

  /** Alert timeframe only — avoids drowning 5m/15m moves in slow 4h average. */
  async scoreForAlertTimeframe(
    symbol: string,
    alertTf: string,
  ): Promise<{ score: number; perTf: Record<string, number> }> {
    const overview = await this.scoreSymbol(symbol);
    const candles = await this.market.getClosesForAnalysis(symbol, alertTf, 60);
    if (!candles.length) {
      return { score: overview.perTf[alertTf] ?? overview.score, perTf: overview.perTf };
    }
    const closes = candles.map(c => c.close);
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const score = technicalBiasFromCandles(closes, highs, lows);
    return { score, perTf: { ...overview.perTf, [alertTf]: score } };
  }
}