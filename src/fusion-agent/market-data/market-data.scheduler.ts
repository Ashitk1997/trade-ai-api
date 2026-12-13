import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MarketDataService } from './market-data.service';
import { defaultSymbols, defaultTimeframes } from '../common/config.helpers';
import { fusionAgentIntervalMs, FusionAgentIntervalJob } from '../fusion-agent-scheduler.util';

@Injectable()
export class FusionAgentMarketDataScheduler extends FusionAgentIntervalJob {
  protected readonly logger = new Logger(FusionAgentMarketDataScheduler.name);
  private tickCount = 0;

  constructor(
    private readonly market: MarketDataService,
    config: ConfigService,
  ) {
    super(config);
  }

  protected intervalMs(config: ConfigService): number {
    if (config.get('FUSION_AGENT_FAST_CANDLE_SYNC') === 'false') {
      return fusionAgentIntervalMs(config, 'FUSION_AGENT_CANDLE_SYNC_MS', 600_000);
    }
    const fast = Number(config.get('FUSION_AGENT_CANDLE_SYNC_FAST_MS') ?? 120_000);
    const slow = fusionAgentIntervalMs(config, 'FUSION_AGENT_CANDLE_SYNC_MS', 600_000);
    return Math.min(fast, slow);
  }

  protected async tick(): Promise<void> {
    if (this.config.get('FUSION_AGENT_CANDLE_SYNC') === 'false') return;
    const symbols = defaultSymbols(this.config);
    const timeframes = defaultTimeframes(this.config);
    const fastTfs = new Set(['5m', '15m']);
    const syncSlow =
      this.config.get('FUSION_AGENT_FAST_CANDLE_SYNC') === 'false' || this.tickCount++ % 5 === 0;
    const activeTfs = syncSlow ? timeframes : timeframes.filter(tf => fastTfs.has(tf));
    const limits: Record<string, number> = { '5m': 400, '15m': 300, '30m': 300, '1h': 250, '4h': 200 };
    for (const symbol of symbols) {
      for (const timeframe of activeTfs) {
        try {
          await this.market.syncHistory({
            symbol,
            timeframe,
            limit: limits[timeframe] ?? 300,
          });
        } catch (e) {
          this.logger.warn(`Fusion sync failed ${symbol} ${timeframe}: ${(e as Error).message}`);
        }
      }
    }
  }
}