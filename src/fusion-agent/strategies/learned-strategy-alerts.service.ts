import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MarketDataService } from '../market-data/market-data.service';
import { LearnedStrategy } from '../journal/schemas/learned-strategy.schema';
import { detectStrategyMatches, RawStrategyMatch } from './learned-strategy-matcher.util';

export type LearnedStrategyMatch = RawStrategyMatch & { occurrenceCount: number };

@Injectable()
export class LearnedStrategyAlertsService {
  constructor(
    @InjectModel(LearnedStrategy.name) private readonly strategies: Model<LearnedStrategy>,
    private readonly market: MarketDataService,
  ) {}

  async hasQualified(ownerId: string, minOccurrence: number): Promise<boolean> {
    const n = await this.strategies.countDocuments({
      ownerId,
      enabled: { $ne: false },
      occurrenceCount: { $gte: minOccurrence },
    });
    return n > 0;
  }

  private async qualifiedMap(ownerId: string, minOccurrence: number): Promise<Map<string, number>> {
    const rows = await this.strategies
      .find({ ownerId, enabled: { $ne: false }, occurrenceCount: { $gte: minOccurrence } })
      .select('name occurrenceCount')
      .lean();
    return new Map(rows.map(r => [r.name, r.occurrenceCount]));
  }

  /** Live chart patterns (no journal DB filter). */
  async detectChartMatches(symbol: string, timeframe: string): Promise<RawStrategyMatch[]> {
    const candles = await this.market.getClosesForAnalysis(symbol, timeframe, 80);
    if (candles.length < 25) return [];
    return detectStrategyMatches(
      candles.map(c => ({
        high: c.high,
        low: c.low,
        close: c.close,
        open: c.open,
      })),
    );
  }

  bestForSide(matches: RawStrategyMatch[], side: string): RawStrategyMatch | undefined {
    const d = side.toUpperCase();
    return matches
      .filter(m => m.side === d)
      .sort((a, b) => b.strength - a.strength)[0];
  }

  async matchForSymbol(ownerId: string, symbol: string, timeframe: string, minOccurrence: number): Promise<LearnedStrategyMatch[]> {
    const qualified = await this.qualifiedMap(ownerId, minOccurrence);
    if (!qualified.size) return [];

    const raw = await this.detectChartMatches(symbol, timeframe);

    return raw
      .filter(m => qualified.has(m.name))
      .map(m => ({ ...m, occurrenceCount: qualified.get(m.name)! }))
      .sort((a, b) => b.strength - a.strength || b.occurrenceCount - a.occurrenceCount);
  }
}