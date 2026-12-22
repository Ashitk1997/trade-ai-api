# API Reference: `/api/v1` (Increments 1–2)

Existing routes (`/brokers/accounts`, `/positions`, `/billing`, `/telegram-group-signals`, …) are unchanged.
All routes need `Authorization: Bearer <JWT>`. Validation errors → 400, missing token → 401, wrong role → 403.
List endpoints accept `page` (≥ 1) and `limit` (1–200, default 50) and return `{ items, page, limit, total, pages }`.

Swagger is available when `SWAGGER_ENABLED=true`: UI at `/api/docs` and JSON at `/api/docs/json` (path set by `SWAGGER_PATH`). It is off by default. If you turn it on in production, protect the path, because it lists every route. The `api/v1` controllers and their DTOs are annotated; older controllers appear with their routes but without body schemas.

## Changed existing route: `PATCH /brokers/accounts/:id` (Increment 2)

Two optional fields were added. Both appear in account responses.

| Field | Type | Rules |
|---|---|---|
| `symbolMap` | object, canonical → broker symbol | up to 100 entries; keys and values are 1–32 letters, digits, `.`, `_`, `#`, `+`, `-`; keys are stored upper-case |
| `symbolSuffix` | string | up to 8 characters; empty string clears it |

Example: `{ "symbolSuffix": "m", "symbolMap": { "US30": "DJ30" } }` sends `XAUUSD` as `XAUUSDm` and `US30` as `DJ30`.

Orders (`POST /brokers/accounts/:accountId/orders`, `POST /brokers/accounts/orders/bulk`) and closes can now return **503** with "The broker did not confirm this order in time and it was NOT resent." Check open positions and pending orders before trying again.

## Terminals

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/api/v1/terminals` | customer | Caller's terminals with current-month connected hours |
| GET | `/api/v1/terminals/status` | customer | Counts by status for the caller; manager `enabled`/`autoReconnect` |
| GET | `/api/v1/admin/terminals?status=&customerId=` | admin | All terminals; `status` ∈ connecting, connected, disconnected, reconnecting, error, disabled |
| GET | `/api/v1/admin/terminals/status` | admin | Global counts + full manager state (leader, last pass, errors) |

Terminal item:
```json
{
  "id": "…", "customerId": "…", "brokerAccountId": "…", "mrpcTerminalId": "…" ,
  "platform": "MT5", "brokerName": "EC Markets", "serverName": "ECMarkets-Server", "accountLogin": "1001",
  "connectionStatus": "connected", "desiredState": "connected",
  "lastConnectedAt": "…", "lastDisconnectedAt": null, "lastHeartbeatAt": "…", "lastError": null,
  "reconnectAttempts": 0, "nextReconnectAt": null,
  "usage": { "month": "2026-12", "connectedHours": 211.5 }
}
```

## Company MRPC billing

| Method | Path | Role | Body / query |
|---|---|---|---|
| GET | `/api/v1/billing/company-wallet` | admin | Wallet settings + internal balance estimate |
| PATCH | `/api/v1/billing/company-wallet` | super admin | `currency` (3 letters), `ratePerTerminalHour`, `lowBalanceThreshold`, `reconciliationTolerance` (0–1), `autoRechargeAuthorized` |
| POST | `/api/v1/billing/company-wallet/provider-balance` | super admin | `balance`, `asOf?` (ISO date, not future) |
| GET | `/api/v1/billing/company-wallet/recharges` | admin | paginated |
| POST | `/api/v1/billing/company-wallet/recharges` | super admin | `amount` > 0, `paidAt`, `currency?`, `reference?` (unique), `method?`, `note?` → 201; duplicate reference → 409 |
| POST | `/api/v1/billing/ledger/adjustments` | super admin | `amount` (signed, ≠ 0), `note` |
| GET | `/api/v1/billing/ledger?type=` | admin | paginated + `totals` by type and `net` |
| GET | `/api/v1/billing/mrpc-usage?month=YYYY-MM&groupBy=terminal\|customer` | admin | Connected hours and estimated cost |
| GET | `/api/v1/billing/mrpc-usage/reconciliations` | admin | paginated |
| POST | `/api/v1/billing/mrpc-usage/reconciliations` | super admin | `month` (completed months only), `providerReportedCost`, `providerReportedHours?`, `notes?` → 201; repeat month → 409 |

Wallet `estimate`:
```json
{
  "estimatedBalance": 47.5,
  "estimatedUsageCostSinceSnapshot": 2.5,
  "basis": "provider_snapshot",
  "lowBalance": false,
  "usageHoursSinceSnapshot": 50,
  "note": "Internal estimate … The MRPC provider balance is authoritative."
}
```

"Recharge" endpoints **record** a payment already made at the provider. No endpoint moves money; `autoRechargeAvailable` is always `false`.

Every super-admin write is recorded in `admin_audit_logs` (`company_wallet.*`, `company_billing.reconcile`).

## Signals

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/api/v1/signals/revisions?limit=` | customer | Caller's Telegram message edit history (requires `TELEGRAM_EDIT_TRACKING=true` to collect); each row includes `applyResults` |
| GET | `/api/v1/signals/order-intents?page=&limit=` | customer | Caller's automated Telegram orders and their recorded state (requires `TELEGRAM_ORDER_INTENTS=true` to collect) |
| GET | `/api/v1/signals/edit-settings` | customer | `{ applySignalEdits, serverEnabled }` |
| PUT | `/api/v1/signals/edit-settings` | customer | Body `{ applySignalEdits: boolean }`. Takes effect only if `serverEnabled` is true. A customer without a Telegram link has nothing to apply, so the value stays `false` |

## Trading audit (Increment 4)

| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/api/v1/audit/trading?page=&limit=&accountId=&outcome=&action=&from=&to=` | customer | Caller's own audit rows, newest first |
| GET | `/api/v1/admin/audit/trading?…&customerId=` | admin | All rows, with the same filters plus `customerId` |

## Async backtests (Increment 4)

All return `503` when `BACKTEST_JOBS_ENABLED` is not `true`.

| Method | Path | Role | Description |
|---|---|---|---|
| POST | `/api/v1/backtests` | customer | Body: same as `POST /strategies/backtest-report`. Returns the job (`queued`). `409` when the caller already has 3 queued/running jobs |
| GET | `/api/v1/backtests?page=&limit=` | customer | Caller's jobs without the full result |
| GET | `/api/v1/backtests/:id` | customer | One job, with `result` once `succeeded`. `404` for another customer's job |
| POST | `/api/v1/backtests/:id/cancel` | customer | Cancels a `queued` job; `409` once it is running or finished |

## Owner console (super admin only)

| Method | Path | Description |
|---|---|---|
| GET | `/api/v1/admin/owner/overview` | Customers by status/plan, UPI revenue this and last month (INR), MRPC estimate, live counts, an attention list (order intents to check, terminals in error, pending payments, plans/add-ons ending in 7 days, failures in 24 h), server memory |
| GET | `/api/v1/admin/owner/customers?search=&planId=&status=&suspended=&page=&limit=` | Customers with plan, status, end date, active add-ons, broker accounts, Telegram status |
| GET | `/api/v1/admin/owner/customers/:customerId` | Subscription and usage, broker accounts, terminals, Telegram link, payments, recent trading actions, MRPC hours this month |
| PATCH | `/api/v1/admin/owner/customers/:customerId/subscription` | `{ planId?, status?, currentPeriodEnd? \| extendDays?, mt5AccountLimit?, activeStrategyLimit?, note? }`. Limits: 0 = plan default. Starter: `extendDays` adds market-open days. Extending an ended subscription makes it active |
| POST | `/api/v1/admin/owner/customers/:customerId/addons` | `{ planId, days, note? }`: grant or extend an add-on |
| DELETE | `/api/v1/admin/owner/customers/:customerId/addons/:planId` | End an add-on now |
| PATCH | `/api/v1/admin/users/:userId/suspended` | Ban or unban: `{ suspended, reason?, showMessage? }`. A ban refuses login, signs the user out of every app within 30 s (each request checks it), stops auto trade, alerts, Telegram copy and push devices, cancels India setups not entered yet, and disconnects MT5 accounts (terminals stopped), the Telegram login and the India broker login (once no India trade is open; the API checks every 5 min). Open trades keep their SL and target. `showMessage` (default true) returns "Your account is blocked. Contact support."; false looks like an ended session (login says wrong password). Unban switches nothing back on and reconnects nothing. The owner account cannot be banned |
| GET | `/api/v1/admin/owner/plans` | All plans and add-ons (hidden too), customer counts, the feature catalog, `featureAccessEnforced` |
| POST | `/api/v1/admin/owner/plans` | `{ planId, kind, name, priceMonthlyUsd?, mt5Accounts?, strategies?, features?, featureAccess?, … }`. Starts hidden (`active: false`) |
| PATCH | `/api/v1/admin/owner/plans/:planId` | Edit price, limits, text, `featureAccess`, `active`, period |
| GET | `/api/v1/admin/owner/order-intents?state=needs_check&page=` | Order intents of every customer (`needs_check` = unknown, not_found, unresolved) |

Customer-facing changes:
- `GET /billing/subscription` and `/billing/usage` add `addons[]`, `features[]` and `featureAccessEnforced`.
- New `GET /billing/addons` lists the add-ons customers can buy.
- `GET /billing/manual-payment/quote?planId=` and `POST /billing/manual-payment/submit` accept any active plan or add-on that has a price. Gateway checkout stays limited to starter/pro/nexus.
- `GET /billing/plans` lists active plans only, without add-ons.
- With `PLAN_FEATURE_ACCESS=true`, a route the plan does not cover returns `403 { code: "PLAN_FEATURE_REQUIRED", feature, message }`.

## Telegram message parser templates

A template is learned from one full message plus the lines that matter. Messages from the chosen groups are read with it first; when no template reads a message, the built-in parser is used. Signals read by a template go to alerts and to MT5 auto-trade like any other signal.

| Method | Path | Description |
|---|---|---|
| GET | `/telegram-group-signals/parser-templates` | The owner's templates |
| POST | `/telegram-group-signals/parser-templates/preview` | `{ sampleMessage, selectedText, roles?, defaultSymbol?, testMessage? }` → `{ lines[{text, role, label, foundInMessage, note?}], rules, warnings, sampleResult, testResult? }`. Saves nothing |
| POST | `/telegram-group-signals/parser-templates` | `{ name, sampleMessage, selectedText, roles?, defaultSymbol?, groupIds?, enabled? }`. Refused (400) unless the sample message reads as a valid trade. At most 100 per owner |
| PATCH | `/telegram-group-signals/parser-templates/:id` | Any of the create fields |
| DELETE | `/telegram-group-signals/parser-templates/:id` | Delete |

`roles` (one per selected line): `entry | sl | tp | symbol | side | ignore`, or null to keep the guessed role. `groupIds` empty means every group.

## Loss guard settings (early exit before SL + re-entry)

Off by default. Shape: `lossGuard: { enabled: boolean, bufferPips?: 1–100000 (default 30), reEntryDelaySec?: 3–600 (default 10) }`.

- Telegram auto-trade account rows and Fusion `mt5AutoTradeAccounts[]`: `profitProtect.lossGuard`. A row keeps `profitProtect` when profit protection or the loss guard is on.
- `PATCH /brokers/accounts/manual-profit-protect/bulk`: `profitProtect.lossGuard`.
- `POST /auto-trade` and the session response: `lossGuardEnabled`, `lossGuardBufferPips`, `lossGuardReEntryDelaySec`. Works only while the session holds one bot position (not basket or capital growth).
- New trade journal exit reason `LOSS_GUARD` (also `PROFIT_PROTECT_FULL`, which was missing from the enum).

## Invoices (payment receipts, no GST)

Numbers look like `TNA/2026-27/0001`: one counter per Indian financial year (April–March, IST). An invoice is issued once per source (`sourceKey`), so retries never make a second one or skip a number.

- Issued automatically when an owner approves a UPI payment (`payment:<requestId>`), and as a ₹0 "Complimentary" receipt when the owner extends a plan, moves its end date later, changes the plan, or grants an add-on (`grant:<uuid>`). On API start, approved payments that have no invoice yet are backfilled. Stripe payments are not invoiced.
- `GET /billing/invoices`: the caller's invoices, newest first (up to 200).
- `GET /billing/invoices/:invoiceId`: one invoice; the customer's own, or any for the super admin. Otherwise 403 "This invoice belongs to another account."
- `GET /admin/owner/invoices?page&limit&from&to&source&q`: `from`/`to` are `YYYY-MM-DD` (IST days), `source` is `payment` or `owner_grant`, `q` searches invoice no, email, name, UTR and plan. Returns `{ rows, total, page, limit, totals: { count, paidCount, amountInr, amountUsd, byMonth[] } }`.
- `GET` / `PUT /admin/owner/invoice-settings`: seller `{ name, address, email, phone, pan, footer }` printed on new invoices. Issued invoices keep the copy they were made with.
- Changed: `GET /billing/manual-payment/mine` now returns up to 100 rows (was 10) for the payment history.

## Daily profit lock (replaces the daily min profit floor guard)

Per MT5 account, IST day, every source (manual, multi, Telegram, Fusion, auto-trade). Today's P&L = broker closed trades + floating.

- `dailyMinProfitUsd` is now the **start** (0 = off). Nothing happens until today's P&L reaches it, so a day in loss is never touched.
- New `dailyProfitLockGivebackPct` (5–90, default 30) on `PATCH /brokers/accounts/:id` and in the account response. Lock = today's peak P&L × (100 − giveback) / 100, and it only moves up. Profit has no cap.
- When the P&L falls to the lock: every open position on the account is closed (winners and losers), and `placeOrder` refuses new orders from every source for the rest of the IST day (409, "No order was sent"). While locked, anything still open is closed on each 3 s tick.
- If the broker's closed-trade history cannot be read, the lock does nothing on that tick (it never closes on a guessed P&L).
- `dailyMinProfitGate` adds `peakPnlUsd`, `lockUsd`, `lockHit`, `lockHitAt`; `floorGuardActive` now mirrors `lockHit`. `GET /brokers/accounts/daily-min-profit-pnl` adds `profitLockGivebackPct`, `peakPnlUsd`, `lockUsd`, `lockHit`.
- `dailyMinProfitApproachUsd` is still accepted and stored but no longer used.
- New optional `dailyProfitLockKeepTrading` (boolean, default `false`) on `PATCH /brokers/accounts/:id` and in the account response. When `true`, new orders are never refused. At a hit the open positions are closed once, and the lock re-arms at once from the booked P&L (peak = booked, lock = booked × (100 − giveback) / 100; `lockHit` stays false). A hit at or below $0 disarms the lock until the start is reached again. The gate adds `lockCount` and `bankedUsd`.

## Loss guard in dollars (added)

- `lossGuard` adds `bufferMode: 'usd' | 'pips'` and `bufferUsdPer001` (0.01–100000, default 1): loss per 0.01 lot before the position closes (0.02 lot = twice). Auto-trade: `lossGuardBufferMode`, `lossGuardBufferUsd`.
- The dollar amount becomes a fixed price distance from the broker symbol specification: `usd × 100 × tickSize / tickValue` (XAUUSD: $1 per 0.01 lot = 1.00). If MetaRPC gives no specification (gold excepted, whose defaults are standard), the guard does nothing for that trade. Cached 10 minutes per terminal and symbol.
- Rows saved without `bufferMode` stay on pips. New forms default to $1 per 0.01 lot.

## User profile (signed-in user only)

All routes act on the caller (no user id in the path) and need the bearer token.

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/users/me/profile` | — | Email, role, joined date, profile fields, `avatarDataUrl` (or null) |
| PATCH | `/users/me/profile` | `fullName, phone, country, city, timezone, dateOfBirth, telegramUsername` (all optional) | `""` clears a field. Time zone must be IANA; birth date YYYY-MM-DD between 1900 and today; Telegram username stored without `@` |
| PUT | `/users/me/avatar` | `{ dataUrl }` | JPG/PNG/WEBP data URL, at most 300 KB decoded; bytes are checked against the type. Apps resize to 256×256 first |
| DELETE | `/users/me/avatar` | — | Removes the photo |
| GET | `/users/me/avatar` | — | The photo as an image (404 when none) |
| POST | `/users/me/password` | `{ currentPassword, newPassword }` | New password: same rules as register. Existing sessions stay signed in until their token expires |

`GET /auth/me` now also returns `fullName` and `avatarUpdatedAt`.

## Symbols (enable / disable)

The owner keeps one master list. A customer can switch off symbols the owner enabled. First run creates the list with only XAUUSD enabled (XAGUSD, EURUSD, GBPUSD, USDJPY, BTCUSD, AUDUSD, USDCAD, USDCHF, NZDUSD, US30, NAS100, ETHUSD disabled).

| Method | Path | Who | Body | Notes |
|---|---|---|---|---|
| GET | `/api/v1/symbols` | signed-in user | — | `{ symbols: [{ symbol, ownerEnabled, enabled }], enabled: string[] }` |
| PATCH | `/api/v1/symbols/me` | signed-in user | `{ symbol, enabled }` | Only symbols in the list; 409 when turning on an owner-disabled symbol |
| GET | `/api/v1/admin/owner/symbols` | super admin | — | `{ symbols: [{ symbol, enabled }] }` |
| PUT | `/api/v1/admin/owner/symbols` | super admin | `{ symbols: [{ symbol, enabled }] }` | Replaces the list; at most 200; names 1–32 of `A-Z 0-9 . _ # -`; no duplicates |

Matching: a typed symbol follows the list entry it belongs to: same letters and digits (`xauusd.r`, `#XAUUSD`), or starts with it (`XAUUSDm`, `US30.cash`), or an alias (`GOLD` → XAUUSD, `SILVER` → XAGUSD). A symbol that matches no entry is allowed.

Enforcement: `placeOrder` (every source: manual, multi-account, auto-trade, Telegram, candlestick, profit-protect re-entry) answers 409 before anything is sent when the symbol is disabled for that user. Saving an auto-trade session with a disabled symbol is refused, unless the save turns both MT5 and Telegram alerts off. Closing, modifying and listing positions are never blocked or hidden.

## Signup plan (free plan for new customers)

A plan with `defaultForNewCustomers: true` (owner → Plans, one plan at most) is given to every new customer as `status: trialing`, with its own limits and market days, and a ₹0 complimentary invoice (`sourceKey: signup:<userId>`). It is not listed or sold on Billing. With no such plan, new customers get the Starter trial as before. Market-open-day counting now applies to any plan with `periodType: market_days`.

## Health

`GET /health` (public) now also returns `pid`, `uptimeSeconds`, `roles`, and `terminalManager { enabled, autoReconnect, isLeader, lastPassStartedAt, lastPassError }`, and (Increment 4) `memoryMb { rss, heapUsed }`.
