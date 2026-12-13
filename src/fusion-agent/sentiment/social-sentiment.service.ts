import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';

@Injectable()
export class SocialSentimentService {
  private readonly logger = new Logger(SocialSentimentService.name);
  /** The index changes once a day: reuse a good value for an hour, and fall back to it for a day. */
  private last?: { at: number; value: number; label?: string };
  private lastWarnAt = 0;
  private static readonly FRESH_MS = 60 * 60 * 1000;
  private static readonly FALLBACK_MS = 24 * 60 * 60 * 1000;

  /** Fear & Greed 0-100 → score -50..+50 (mainly BTC). Gold uses mild neutral bias. */
  async scoreForSymbol(symbol: string): Promise<{ score: number; detail: string }> {
    if (symbol !== 'BTCUSD') {
      return { score: 0, detail: 'Social index N/A for gold; news-weighted only.' };
    }
    if (this.last && Date.now() - this.last.at < SocialSentimentService.FRESH_MS) {
      return this.toScore(this.last.value, this.last.label);
    }
    try {
      const { data } = await axios.get('https://api.alternative.me/fng/', {
        params: { limit: 1 },
        timeout: 10000,
      });
      const v = Number(data?.data?.[0]?.value);
      const label = data?.data?.[0]?.value_classification as string | undefined;
      if (!Number.isFinite(v)) return { score: 0, detail: 'F&G unavailable' };
      this.last = { at: Date.now(), value: v, label };
      return this.toScore(v, label);
    } catch (e) {
      if (Date.now() - this.lastWarnAt > SocialSentimentService.FRESH_MS) {
        this.lastWarnAt = Date.now();
        this.logger.warn(`F&G: ${(e as Error).message}${this.last ? ' (using the last value)' : ''}`);
      }
      if (this.last && Date.now() - this.last.at < SocialSentimentService.FALLBACK_MS) {
        return this.toScore(this.last.value, this.last.label);
      }
      return { score: 0, detail: 'F&G fetch failed' };
    }
  }

  private toScore(v: number, label?: string): { score: number; detail: string } {
    return { score: Math.max(-50, Math.min(50, v - 50)), detail: `Crypto Fear & Greed: ${v} (${label ?? 'n/a'})` };
  }
}