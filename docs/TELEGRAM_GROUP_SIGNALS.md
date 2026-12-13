# Telegram Group Signal Reader

Add-on inside **trade-ai-api** (Intraday / alert stack). Reads **your** joined Telegram groups via **MTProto (GramJS)**. Parses signals, stores JSON in MongoDB, optionally forwards a summary to the **existing** bot alert channel (`TelegramAlertService`). **Read-only by default.** Optional **MT5 auto-trade** (`PATCH /telegram-group-signals/settings/auto-trade`): limit/stop or market (entry tolerance), SL + TP3/TP1. **Threaded re-entries** (e.g. reply `BUY again same level` to the original signal) reuse that message’s entry, SL, and targets; side comes from the reply when unambiguous. Deleted signal messages cancel pending or close the linked ticket.

## Environment

| Variable | Purpose |
|----------|---------|
| `TELEGRAM_API_ID` | my.telegram.org app id |
| `TELEGRAM_API_HASH` | my.telegram.org app hash |
| `BROKER_CREDENTIAL_ENCRYPTION_KEY` | Optional if new install; required to decrypt existing stored Telegram `StringSession` |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | Optional: live mirror to bot chat when `notifyLiveSignals` is on |

Per-user Telegram login is done through the API (phone → OTP → 2FA), not via `TELEGRAM_USER_SESSION` in `.env`.

## Connect Telegram (API)

1. `POST /telegram-group-signals/connect/phone` `{ "phoneNumber": "+91..." }`
2. `POST /telegram-group-signals/connect/code` `{ "code": "12345" }`
3. If needed: `POST /telegram-group-signals/connect/password` `{ "password": "..." }`
4. `GET /telegram-group-signals/status`

## Select groups

1. `GET /telegram-group-signals/groups/discover` — list accessible groups
2. `POST /telegram-group-signals/groups` — body `{ "groups": [{ "chatId", "title", "enabled": true }] }`
3. `PATCH /telegram-group-signals/groups/:chatId` — `{ "enabled": true|false }`

## Live vs history

- **Live:** enabled groups; dedupe by `groupId + messageId`
- **History:** `POST /telegram-group-signals/groups/:chatId/import-history` `{ "limit": 100 }` (no bot notify)

## Signals

- `GET /telegram-group-signals/signals` — all rows (incl. rejected)
- `GET /telegram-group-signals/signals/received` — integration queue for other services
- `POST /telegram-group-signals/signals/export` — `.xlsx` download; body `{ chatIds[], range: today|last_week|last_3_months|custom, fromDate?, toDate? }` (IST dates); one sheet per group

## Optional bot notify

`PATCH /telegram-group-signals/settings/notify-live` `{ "enabled": true }` — uses existing `TelegramAlertService` only; does not change auto-trade logic.

## CLI session (optional)

`node scripts/telegram-user-login.mjs` — legacy helper; production flow uses API connect above.

## UI

- **Web:** sidebar / mobile menu → **TG group signals** → `/telegram-signals`
- **Mobile:** drawer **More** → **TG group signals**