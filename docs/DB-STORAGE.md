# MongoDB — what we store (and what we skip)

## Required (business / UI)

| Collection | Purpose |
|------------|---------|
| `users`, `broker_accounts` | Auth, MT5 sessions |
| `open_positions`, `pending_orders` | Fast positions UI + WebSocket hydrate (mirror of MT5) |
| `telegram_ingested_signals` | Parsed signals, auto-trade tickets, trail state |
| `telegram_user_links`, `telegram_monitored_groups` | TG settings |
| `auto_trade_sessions` | Strategy bot per account |
| `push_devices` | FCM tokens |

## Telegram signals (deduped text)

- **One copy** of message text: field `rawMessage` (max 2000 chars).
- `payload` does **not** repeat `rawMessage` (smaller documents).
- **REJECTED** rows use a **minimal** `payload` (symbol/side/source only); reason is `rejectReason` only.

## Auto-expire (TTL indexes)

| Collection | TTL |
|------------|-----|
| `push_notification_logs`, `push_dedup` | 14 days |
| `position_events`, `account_sync_logs` | 7 days |
| `news_audit_logs` | 30 days |

TTL applies to **new** index on deploy; old rows age out after the window.

## Reduced write volume

- **No** `position_events` row on every profit tick — profit stays on `open_positions` only.

## Optional cleanup (ops)

Old duplicate `rawMessage` inside `payload` on `telegram_ingested_signals` can be stripped in a one-off Mongo script; API read path hydrates `rawMessage` for the UI.

## Intentionally not in DB

- Live MT5 ticks (MetaRPC streams)
- Full MetaRPC OnTrade JSON (only slim fields on position rows + short-lived `position_events` for opens/closes)