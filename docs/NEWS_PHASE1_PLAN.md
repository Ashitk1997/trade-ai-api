# Economic News — Phase 1 Implementation Plan

**Scope:** MVP only (no impact scoring engine, no historical backfill, no mobile, no FOMC NLP).

## Goals

1. Fetch US / USD economic calendar from a modular provider (FMP default; Trading Economics adapter stub).
2. Persist events in MongoDB with UTC timestamps and IST display fields.
3. Background sync on `NEWS_SYNC_INTERVAL` (same pattern as `AutoTradeScheduler`).
4. Authenticated REST APIs for calendar + provider health.
5. `NewsRiskFilterService` — block **automated** XAUUSD orders only during configurable high-impact windows.
6. Web: BFF routes + dashboard page (calendar table + risk status strip).

## Non-goals (Phase 2+)

- `NewsImpactService`, weighted scoring, DXY/10Y confirmation.
- Telegram alerts for news (except optional log).
- Per-event interpretation rules (CPI/NFP).
- Historical reaction snapshots / backtest prep.
- `trade-ai-mobile` screens.

## Architecture

```
news/
  providers/          # NewsProvider interface → FMP, TradingEconomics
  schemas/            # EconomicNews, NewsSyncState, NewsRiskSettings, NewsAuditLog
  news-sync.service   # upsert by eventId, rate-limit aware
  news-sync.scheduler # setInterval
  news-calendar.service
  news-risk-filter.service
  news.controller     # @Controller('news')
```

**Integration points**

| Location | Change |
|----------|--------|
| `AppModule` | import `NewsModule` |
| `BrokersModule` | import `NewsModule`; inject filter in `BrokerAccountService.placeOrder` |
| `config/env.validation.ts` | optional `NEWS_*` vars |
| `trade-ai-web` | `/app/api/news/**`, `/news` page, dashboard nav |

**Order gate logic (Phase 1)**

- Run filter when `symbol` is gold (`XAUUSD` / `GOLD`) and order comment is auto (`TradeAIPro-AUTO` or telegram execution comments).
- Manual orders (`TradeAIPro-Manual`) skip unless user enables `blockManualDuringNews`.
- Fail-safe: if provider down/stale → `NEWS_STALE_POLICY` = `block` \| `warn` \| `allow` (default `block` for auto only).

## API (Phase 1)

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/news/calendar` | Paginated list, filters: impact, status, search |
| GET | `/news/calendar/today` | IST today |
| GET | `/news/calendar/upcoming` | Next 7 days |
| GET | `/news/calendar/:eventId` | Single event |
| GET | `/news/risk/status` | TRADING_ALLOWED / WARNING / BLOCKED + next event |
| GET | `/news/risk/settings` | User settings |
| PATCH | `/news/risk/settings` | Windows, enable filter, stale policy, manual override |
| GET | `/news/provider/status` | Last sync, error, configured |

## Environment

```
NEWS_PROVIDER=fmp|trading_economics
NEWS_API_KEY=
NEWS_API_BASE_URL=          # optional override
NEWS_SYNC_INTERVAL=300000   # ms, default 5m
NEWS_TIMEZONE=Asia/Kolkata
NEWS_STALE_POLICY=block     # block|warn|allow when sync stale
NEWS_STALE_MAX_AGE_MS=900000
```

## Database indexes

- `EconomicNews.eventId` unique
- `EconomicNews.dateUtc` + `importance`
- `NewsRiskSettings.ownerId` unique

## Testing (Phase 1)

- Unit: eventId stability, IST formatting, risk window math, auto vs manual comment detection.
- Unit: stale policy behavior.
- Integration: calendar service query filters (in-memory mongo or mocked model).

## Rollout checklist

1. Add env vars (no key = sync no-op, APIs return empty + provider status `unconfigured`).
2. Deploy API + verify `/health` and `/news/provider/status`.
3. Add FMP key → confirm sync populates US events.
4. Enable auto-trade session → confirm block logs in `NewsAuditLog` during CPI window (manual test).