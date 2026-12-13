import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FmpNewsProvider } from './providers/fmp-news.provider';
import { TradingEconomicsNewsProvider } from './providers/trading-economics-news.provider';
import type { NewsCalendarProvider } from './news-provider.types';
import { newsDisplayTimezone } from './news-timezone.util';

@Injectable()
export class NewsConfigService {
  constructor(
    private readonly config: ConfigService,
    private readonly fmp: FmpNewsProvider,
    private readonly te: TradingEconomicsNewsProvider,
  ) {}

  providerName(): string {
    return (this.config.get<string>('NEWS_PROVIDER')?.trim().toLowerCase() || 'fmp');
  }

  timezone(): string {
    return newsDisplayTimezone(this.config.get<string>('NEWS_TIMEZONE'));
  }

  syncIntervalMs(): number {
    const raw = Number(this.config.get<string>('NEWS_SYNC_INTERVAL') ?? 300_000);
    return Number.isFinite(raw) && raw >= 60_000 ? raw : 300_000;
  }

  staleMaxAgeMs(): number {
    const raw = Number(this.config.get<string>('NEWS_STALE_MAX_AGE_MS') ?? 900_000);
    return Number.isFinite(raw) && raw >= 60_000 ? raw : 900_000;
  }

  defaultStalePolicy(): 'block' | 'warn' | 'allow' {
    const raw = this.config.get<string>('NEWS_STALE_POLICY')?.trim().toLowerCase();
    if (raw === 'warn' || raw === 'allow') return raw;
    return 'block';
  }

  isConfigured(): boolean {
    return Boolean(this.config.get<string>('NEWS_API_KEY')?.trim());
  }

  /** When false, calendar/impact does not block or gate broker orders (news UI still works). */
  tradeFilterEnforced(): boolean {
    const raw = this.config.get<string>('NEWS_TRADE_FILTER_ENABLED')?.trim().toLowerCase();
    return raw === 'true' || raw === '1' || raw === 'yes';
  }

  activeProvider(): NewsCalendarProvider {
    const name = this.providerName();
    if (name === 'trading_economics' || name === 'tradingeconomics') return this.te;
    return this.fmp;
  }
}