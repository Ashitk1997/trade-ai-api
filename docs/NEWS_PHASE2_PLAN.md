# Economic News — Phase 2

## In scope

- `NewsImpactService` + weighted scoring (normalized when data missing).
- Event-specific fundamental rules (CPI, NFP, unemployment/claims inverse, FOMC → neutral w/o text).
- Yahoo macro confirmation: XAU (`GC=F`), DXY (`DX-Y.NYB`), 10Y (`^TNX`) — 5m/15m post-release.
- `NewsImpact` persistence + APIs: `/news/impact/latest|history|:eventId`.
- Post-sync impact recalculation when releases update.
- Telegram alerts (deduped by eventId + type) via `NEWS_TELEGRAM_ALERTS`.
- Web: impact tab + event detail panel on `/news`.

## Out of scope (Phase 3+)

- Full historical backtest snapshots, mobile UI, Trading Economics, FOMC NLP.
- Per-user Telegram chat routing (uses `TELEGRAM_CHAT_ID`).