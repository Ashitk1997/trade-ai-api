# Database Schema: Collections Added in Increments 1–3

No existing collection was altered, renamed or backfilled. No migration is required: new collections are created on first write, and Mongoose builds the indexes at startup (`autoIndex` default).

## `leaseLocks`

| Field | Type | Notes |
|---|---|---|
| `_id` | string | Lock key, e.g. `terminal-manager:leader`, `company-billing:alerts` |
| `owner` | string | `host:pid:random` of the holder |
| `token` | number | Fencing token, +1 on every acquisition |
| `expiresAt` | Date | Compared with the DB clock (`$$NOW`) |
| `acquiredAt` | Date | |

Indexes: `_id`, `{ expiresAt: 1 }`.

## `terminalSessions`

| Field | Type | Notes |
|---|---|---|
| `brokerAccountId` | ObjectId | **unique** |
| `customerId` | ObjectId | `users._id` |
| `mrpcTerminalId` | string? | Current MRPC terminal id; absent when none |
| `platform`, `brokerName`, `serverName`, `accountLogin` | | Copied from the broker account |
| `connectionStatus` | enum | `connecting, connected, disconnected, reconnecting, error, disabled` |
| `desiredState` | enum | `connected, disconnected` (what the customer asked for) |
| `lastConnectedAt`, `lastDisconnectedAt`, `lastHeartbeatAt`, `lastCheckedAt` | Date | |
| `lastError` | string | ≤ 300 chars, never contains credentials |
| `reconnectAttempts`, `consecutiveCheckFailures` | number | |
| `nextReconnectAt` | Date | Backoff gate |
| `managedBy` | string | Lease owner that last acted |

Indexes: `{ brokerAccountId: 1 }` unique · `{ customerId: 1, connectionStatus: 1 }` · `{ connectionStatus: 1, desiredState: 1, nextReconnectAt: 1 }` · `{ mrpcTerminalId: 1 }` sparse.

## `terminalUsageSegments`

| Field | Type | Notes |
|---|---|---|
| `brokerAccountId`, `customerId` | ObjectId | |
| `mrpcTerminalId`, `platform` | string | |
| `startedAt` | Date | |
| `lastSeenAt` | Date | Advanced by healthy checks (`$max`) |
| `endedAt` | Date? | Set on release |
| `open` | boolean | |
| `closedReason` | string | `released`, `replaced`, `user_disconnect`, `account_removed`, `account_missing`, `released_external` |

Duration = `(endedAt ?? lastSeenAt) − startedAt`.
Indexes: `{ brokerAccountId: 1 }` **unique, partial `open: true`** · `{ startedAt: 1, endedAt: 1 }` · `{ customerId: 1, startedAt: -1 }` · `{ brokerAccountId: 1, startedAt: -1 }`.

## `companyWallets`

Single document `key: "mrpc"`: `currency`, `providerReportedBalance`, `providerBalanceAsOf`, `ratePerTerminalHour`, `lowBalanceThreshold`, `reconciliationTolerance` (0–1), `autoRechargeAuthorized` (informational; nothing auto-recharges), `lastLowBalanceAlertAt`. Index: `key` unique.

## `mrpcRecharges`

`amount` (> 0), `currency`, `paidAt`, `reference`, `method`, `note`, `recordedBy`.
Indexes: `{ paidAt: -1 }` · `{ reference: 1 }` unique where `reference` is a string (prevents double entry of one invoice).

## `billingLedger` (append-only)

`type` (`recharge` | `provider_charge` | `adjustment`), `amount` (signed: + credit, − debit), `currency`, `month` (`YYYY-MM`), `refId`, `note`, `createdBy`.
Indexes: `{ createdAt: -1 }` · `{ type: 1, month: 1 }`.

## `usageReconciliations`

`month` (**unique**), `currency`, `estimatedHours`, `ratePerTerminalHour`, `estimatedCost`, `providerReportedCost`, `providerReportedHours`, `variance` (provider − estimate), `varianceRatio`, `withinTolerance`, `notes`, `reconciledBy`, `ledgerEntryId`.

## `telegram_signal_revisions` (append-only)

`ownerId`, `groupId`, `messageId`, `sourceMessageKey` (`tg:<groupId>:<messageId>`), `editDate`, `rawMessage`, `originalSignalId`, `originalStatus`, `executedBefore`, `parsed` (summary), `parseError`, `changes[]`, `classification`, `applyResults[]` (Increment 3: per position `{ accountId, ticket, status: applied|skipped|failed, stopLoss?, takeProfit?, reason? }`).
Indexes: `{ ownerId, groupId, messageId, editDate }` unique · `{ ownerId, createdAt: -1 }` · `{ ownerId, sourceMessageKey }`.

## `telegramOrderIntents` (Increment 3)

One row per automated Telegram/Fusion order, written before `/OrderSend` when `TELEGRAM_ORDER_INTENTS=true`.

`intentKey` (`<groupId>:<messageId>:<signal|smart>:<accountId>:<n>`, **unique**), `ownerId`, `accountId`, `groupId`, `messageId`, `leg`, `comment` (`TG-<messageId>`), `symbol` (broker symbol sent), `side`, `volume`, `orderType`, `state`, `ticket`, `pending`, `error`, `reconcileAttempts`, `lastReconciledAt`, `resolvedAt`.

| state | meaning |
|---|---|
| `sending` | written before the send; outcome not known yet (a crash leaves it here) |
| `placed` | broker returned a ticket |
| `failed` | refused; nothing was created |
| `unknown` | broker did not confirm; nothing found right away |
| `recovered` | found later by comment in broker state |
| `not_found` | nothing found after 10 minutes |
| `unresolved` | broker unreadable or ambiguous for 24 hours; a human must check |

Indexes: `{ intentKey }` unique · `{ state, createdAt }` · `{ ownerId, createdAt: -1 }` · `{ accountId, comment }`.

## `tradingAuditLogs` (Increment 4)

One row per write request (non-GET) to broker accounts, auto-trade, Telegram signal settings and `/api/v1/signals`, when `TRADING_AUDIT_LOG` is not `false`.

`actorId`, `actorRole`, `action` (`<METHOD> <route path>`), `accountId` (from the `:accountId` route parameter, else from `body.accountId`, when it is an ObjectId), `params`, `body` (sanitised: keys matching password/secret/token/session/code/otp/phone/api key/authorization/cipher are replaced by `[redacted]`; strings, arrays and depth are capped), `outcome` (`success`/`error`), `statusCode` (errors only), `error` (message, 300 chars), `ip`, `userAgent`, `durationMs`, `createdAt`.

Indexes: `{ actorId, createdAt: -1 }` · `{ accountId, createdAt: -1 }` · `{ createdAt: -1 }`. No TTL: see `deployment.md` for pruning.

## `backtestJobs` (Increment 4)

`ownerId`, `input` (same body as `POST /strategies/backtest-report`), `status` (`queued` → `running` → `succeeded`/`failed`; `cancelled` from `queued` only), `attempts`, `workerId`, `heartbeatAt`, `startedAt`, `finishedAt`, `result` (full report; dropped when larger than 12 MB, then `resultTruncated: true`), `summary`, `provenance` (data source, symbol, timeframe, date range, cost settings, engine), `error`.

A worker claims a job with one atomic update and refreshes `heartbeatAt` every 30 s. A `running` job without a heartbeat for 15 minutes is requeued once, then failed. A result is stored only if the job is still `running` under the same `workerId`.

Indexes: `{ status, createdAt }` · `{ ownerId, createdAt: -1 }`.

## Changed for the owner console (plans and add-ons)

- `billing_plans.planId`: any slug (`^[a-z0-9][a-z0-9_-]{1,31}$`), no longer only starter/pro/nexus.
- `billing_plans.kind`: `plan` | `addon` (missing = `plan`).
- `billing_plans.featureAccess`: feature keys the plan grants (`auto_trade`, `telegram_signals`, `telegram_auto_trade`, `candlestick`, `india_candlestick`, `india_auto_trade`, `fusion_agent`, `multi_trade`, `backtest`, `reports`). Missing = every feature except `india_auto_trade`. `features` stays the pricing-card text.
- `subscriptions.planId`: any plan id.
- `subscriptions.addons[]`: `{ planId, currentPeriodEnd, source: payment | admin | trial, grantedAt }`. An add-on counts while `currentPeriodEnd` is in the future; revoking sets it to now. The row is kept.
- `payment_requests.planId`: any plan or add-on id. `payment_requests.kind`: `plan` | `addon` (missing = `plan`).
- Owner actions are recorded in `admin_audit_logs` as `owner.subscription.update`, `owner.addon.grant`, `owner.addon.revoke`, `owner.plan.create` and `owner.plan.update`, with before/after values.

## Changed existing collections (Increment 3)

- `telegram_user_links.applySignalEdits` (boolean, default `false`): customer opt-in for applying signal edits.

## `telegram_parser_templates`

`ownerId`, `name`, `enabled` (default true), `groupIds[]` (empty = all groups), `defaultSymbol`, `sampleMessage` (≤ 6000), `selectedText` (≤ 3000), `lineRoles[]` ('' = guessed), `rules[] { role: entry|sl|tp|symbol|side, label[] }`, timestamps. Label tokens are upper-case words, `{SIDE}` (BUY/SELL/LONG/SHORT) or `{N}` (TP number).

## Changed for the loss guard

- `telegram_user_links` account `profitProtect.lossGuard` (also used by Fusion `mt5AutoTradeAccounts`): `{ enabled, bufferPips, reEntryDelaySec }`.
- `brokerAccounts.manualProfitProtect.lossGuard`: same shape.
- `telegram_ingested_signals` trade executions: phase `WATCH_LOSS_REENTRY`; `lossGuardExitPrice`, `lossGuardStopLoss`, `lossGuardTakeProfit`, `lossGuardVolume`, `lossGuardExitedAt`, `lossGuardBackSince`, `lossGuardCycles` (default 0), `lossGuardDone`, `lossGuardLastError`.
- `manualProtectWatches`: phase `WATCH_LOSS_REENTRY`; the same lossGuard fields plus `lossGuardReenteredAt`.
- `autoTradeSessions`: `lossGuardEnabled` (default false), `lossGuardBufferPips` (30), `lossGuardReEntryDelaySec` (10); `reentryWatch.source` adds `loss_guard` with `reentryWatch.lossGuard { exitPrice, stopLoss, takeProfit, exitedAt, backSince, cycles }`.
- `tradeJournals.exitReason` adds `LOSS_GUARD` and `PROFIT_PROTECT_FULL`.

## Invoices

- `invoices`: `invoiceNo` (unique), `financialYear`, `seq`, `userId`, `customerName`, `customerEmail`, `kind` (plan | addon), `planId`, `description`, `periodStart`, `periodEnd`, `amountInr`, `amountUsd`, `method` (upi | complimentary), `source` (payment | owner_grant), `sourceKey` (unique), `paymentRequestId`, `utr`, `payerName`, `issuedAt`, `seller { name, address, email, phone, pan, footer }`, `note`, timestamps.
- `invoice_counters`: `_id` = financial year (e.g. `2026-27`), `seq`.
- `invoice_settings`: one document `_id: 'default'` with the seller fields.

## Changed for the daily profit lock

- `brokerAccounts.dailyProfitLockGivebackPct` (default 30). `dailyMinProfitUsd` is now the lock start.
- `brokerAccounts.dailyMinProfitGate` adds `peakPnlUsd`, `lockUsd`, `lockHit`, `lockHitAt` (per IST day).
- `brokerAccounts.dailyProfitLockKeepTrading` (default false, opt-in): close once at a lock hit, re-arm at once, never refuse orders. The gate adds `lockCount`, `bankedUsd`.

## Changed for the loss guard in dollars

- `telegram_user_links` account `profitProtect.lossGuard`: `bufferMode` (no default: missing = pips), `bufferUsdPer001` (default 1). Same keys inside `brokerAccounts.manualProfitProtect.lossGuard` and Fusion `mt5AutoTradeAccounts[].profitProtect.lossGuard`.
- `autoTradeSessions`: `lossGuardBufferMode` (no default), `lossGuardBufferUsd` (default 1).

## Transactions

Recharge + ledger entry, and reconciliation + ledger entry, are written in one transaction when MongoDB supports it (replica set / Atlas). On a standalone server the service logs a warning and writes sequentially, in an order that keeps the unique indexes authoritative (the recharge/reconciliation row is written first, so a duplicate stops before the ledger entry).

## Added fields

### `users` (profile)

| Field | Type | Notes |
|---|---|---|
| `fullName` | String ≤80 | optional |
| `phone` | String ≤24 | optional |
| `country`, `city` | String ≤60 | optional |
| `timezone` | String ≤64 | IANA zone |
| `dateOfBirth` | String | YYYY-MM-DD |
| `telegramUsername` | String ≤32 | without `@` |
| `avatarDataUrl` | String | `select: false`; 256×256 photo as a data URL |
| `avatarUpdatedAt` | Date | changes when the photo is set or removed |

### `users` (symbols)

| Field | Type | Notes |
|---|---|---|
| `disabledSymbols` | [String] | symbols this user switched off; only names from the owner list are stored |

### `symbol_settings` (new)

One document, `key: "global"` (unique). `symbols: [{ symbol, enabled }]` is the owner master list; created with the default list (only XAUUSD enabled) on first read. `updatedBy` holds the last owner user id.

### `billing_plans`

| Field | Type | Notes |
|---|---|---|
| `defaultForNewCustomers` | Boolean (default false) | at most one plan; given on signup, not sold on Billing |
