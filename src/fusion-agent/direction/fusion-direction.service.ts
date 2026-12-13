import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { FusionDirection } from './fusion-direction.schema';
import {
  FUSION_DIRECTION_MAX_AGE_MS,
  fusionScoresBySymbol,
  fusionSymbolKey,
  type FusionScoreRow,
} from './fusion-direction.util';

/**
 * Stores the latest Fusion score per owner + symbol in MongoDB, so processes that do not run the Fusion agent
 * (the position workers) can read it. Reads are cached for a few seconds: monitors tick every second.
 */
@Injectable()
export class FusionDirectionService {
  private readonly logger = new Logger(FusionDirectionService.name);
  private readonly cache = new Map<string, { at: number; score: number | null }>();

  constructor(@InjectModel(FusionDirection.name) private readonly directions: Model<FusionDirection>) {}

  /** Called after each Fusion run for an owner. Failures are logged and never break the run. */
  async record(ownerId: string, rows: FusionScoreRow[], evaluatedAt = new Date()): Promise<void> {
    try {
      const scores = fusionScoresBySymbol(rows);
      if (scores.size === 0) return;
      await this.directions.bulkWrite(
        [...scores].map(([symbol, score]) => ({
          updateOne: {
            filter: { ownerId, symbol },
            update: { $set: { score, evaluatedAt } },
            upsert: true,
          },
        })),
        { ordered: false },
      );
    } catch (error) {
      this.logger.warn(`Fusion direction save failed for ${ownerId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Fresh score for this owner and (broker) symbol, or null when there is none or it is too old. */
  async latestScore(ownerId: string, symbol: string, maxAgeMs = FUSION_DIRECTION_MAX_AGE_MS): Promise<number | null> {
    const key = `${ownerId}:${fusionSymbolKey(symbol)}`;
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && now - cached.at < 5_000) return cached.score;
    let score: number | null = null;
    try {
      const row = await this.directions
        .findOne({ ownerId, symbol: fusionSymbolKey(symbol) })
        .select('score evaluatedAt')
        .lean()
        .exec();
      if (row && now - new Date(row.evaluatedAt).getTime() <= maxAgeMs && Number.isFinite(row.score)) score = row.score;
    } catch (error) {
      this.logger.warn(`Fusion direction read failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.cache.set(key, { at: now, score });
    return score;
  }
}
