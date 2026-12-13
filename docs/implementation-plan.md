# Multi-Customer Trading Platform: Implementation Plan

Companion to `architecture-audit.md`. Plan date: 2026-12-12.

## Principles

1. **Deploying new code changes nothing until a flag is switched on.** Every behaviour change (auto re-login, subscription gating, process roles) is behind an env flag whose default keeps today's behaviour.
2. **Extend, don't fork.** Customers are `users`; broker accounts stay in `brokerAccounts`; MRPC calls go through `MetaRpcConnectionService`; orders go through `BrokerAccountService`.
3. **No invented MRPC calls.** Only the endpoints listed in the audit §4 are used.
4. **No new infrastructure is required for the first increments.** Coordination uses MongoDB leases, which work with one or many PM2 processes. Redis/BullMQ is planned behind an interface for later, once Redis is installed on the server.
5. **New logic that decides money or orders is a pure function with unit tests**, because Nest-importing specs cannot load under the current Jest setup (audit §2).
6. Existing routes are untouched. New routes live under the literal path `api/v1/...`.

## Increment 1 (this change set)

| # | Work | Location | Flag |
|---|---|---|---|
| 1.1 | Platform primitives: process roles, backoff with jitter, MongoDB lease lock with fencing tokens | `src/modules/platform/` | `PROCESS_ROLES` (default `all`) |
| 1.2 | Terminal registry: `terminalSessions` (state, heartbeat, reconnect attempts, lease owner) and `terminalUsageSegments` (connected time) | `src/modules/terminals/` | always records; read-only effect |
| 1.3 | Terminal manager loop: lease-owned health checks, state transitions, optional auto re-login with backoff + jitter | `src/modules/terminals/terminal-manager.service.ts` | `TERMINAL_MANAGER_ENABLED` (default `false`), `TERMINAL_AUTO_RECONNECT` (default `false`) |
| 1.4 | Terminal APIs: `GET /api/v1/terminals`, `GET /api/v1/terminals/status`, admin `GET /api/v1/admin/terminals` | `src/modules/terminals/terminals.controller.ts` | — |
| 1.5 | Subscription gate for **new automated entries only** (Telegram auto-trade). Never closes, never blocks SL/TP or manual close | `src/billing/subscription-entitlement.*` + hook in Telegram execution | `SUBSCRIPTION_GATE_AUTOMATION` (default `false`) |
| 1.6 | Company MRPC billing: wallet, recharges, ledger, monthly usage from usage segments, reconciliation against admin-entered provider figures, low-balance flag | `src/modules/company-billing/` | admin/super-admin only |
| 1.7 | Telegram edited messages: revision history + `sourceMessageKey`; edits are recorded and the owner notified, **never auto-executed** | `src/telegram-group-signals/` | `TELEGRAM_EDIT_TRACKING` (default `false`) |
| 1.8 | Health endpoint reports process roles and terminal manager state | `src/health/` | — |

## Increment 2 (done)

| # | Item | Status |
|---|---|---|
| 2.1 | Jest runs Nest 12 ESM (`node --experimental-vm-modules`, Node 24 in CI); broken spec mocks repaired | done |
| 2.2 | Broker symbol mapping on `brokerAccounts` (`symbolMap`, `symbolSuffix`), applied in the Telegram execution, trail-SL and profit-protect paths | done |
| 2.3 | `/OrderSend` and `/OrderClose` are never retried; a transport failure raises `MetaRpcUnknownOutcomeError` | done |
| 2.4 | Telegram orders: after an unknown outcome, recover the ticket from broker state by comment (`TG-<messageId>`); never resend | done |
| 2.5 | Full closes: after an unknown outcome, confirm by fresh position lookup; never resend | done |
| 2.6 | Swagger UI and JSON for the API, opt-in (`SWAGGER_ENABLED`); `api/v1` controllers and DTOs annotated | done |

Moved to Increment 3:
- Wire `executionJobs` (persisted idempotency key and state before `/OrderSend`) into the Telegram path. Increment 2 covers the unknown-outcome case by comment lookup, but there is still no persisted record written before the send.
- Symbol mapping in the auto-trade (strategy) path; it currently uses the canonical symbol.
- Apply signal edits (SL/TP changes) to open positions, only after an explicit per-customer opt-in. Revisions are recorded today but not applied.

## Increment 3, part 1 (this change set: no new infrastructure)

| # | Item | Status |
|---|---|---|
| 3.1 | `telegramOrderIntents`: each automated Telegram/Fusion order is recorded before `/OrderSend`; a unique key per signal + leg + account blocks a second send (`TELEGRAM_ORDER_INTENTS`) | done |
| 3.2 | Background reconciler (lease, `execution-worker` role) finds orders left `sending`/`unknown` by a crash or timeout, by comment in broker state; never sends; notifies the customer | done |
| 3.3 | Signal edits applied to open positions for customers who opted in (`TELEGRAM_EDIT_APPLY` + `PUT /api/v1/signals/edit-settings`): risk-reducing SL only; TP only if unchanged since placement | done |
| 3.4 | Auto-trade symbol mapping | **not done, by decision**: strategy sessions already use the broker's own symbol for candles and orders (`session.symbol`, 83 uses), so mapping only the order would split candles and orders across two symbols |

Why `executionJobs` was not reused: it is built for strategy assignments (`assignmentId`, `strategyId`, `strategyVersion` are required, and `{accountId, signalId}` is unique for a single order per signal). Telegram signals can open several orders per account (Smart Order legs), so they got their own collection.

Known gaps in part 1:
- A recovered order (found by the reconciler) is not attached to the signal record, so trailing SL and profit protect do not manage it. The customer is told to check it in MT5. Attaching it automatically is possible, but it would start automated SL changes on a position nobody confirmed.
- Pending orders do not receive edits. If a pending order fills later, it keeps the original SL/TP.
- The signal record's `payload` keeps the original levels. Only `tradeExecutions[].currentStopLoss` is updated when an edited SL is applied.

## Increment 3, part 2 (this change set)

| # | Item | Status |
|---|---|---|
| 3.5 | Every background loop honours `PROCESS_ROLES` (13 loops plus the position stream start, bot polling and paper resume) | done |
| 3.6 | Telegram listener: refreshOwner is a no-op without the `telegram` role; per-session lease (`TELEGRAM_LISTENER_LEASES`), with handover and disarm | done |
| 3.7 | Telegram listener cap made configurable (`TELEGRAM_LISTENER_MAX_OWNERS`, default 50 as before), in a deterministic order, with a warning when customers are left out | done |
| 3.8 | Worker processes bind HTTP to `127.0.0.1` | done |
| 3.9 | `ecosystem.split.example.cjs` (2 processes), copied into the release bundle | done (experimental) |
| 3.10 | News settings seed tolerates a concurrent insert (found by the 2-process boot test) | done |
| — | Redis + BullMQ | **not started**; see below |

Redis + BullMQ was not added. Nothing in the code needs a cross-process queue today: orders are serialised per terminal in-process, and duplicate protection comes from MongoDB unique keys and leases. Redis alone cannot give exactly-once execution either. Adding it means a new server dependency to install, secure and monitor. Decide when a concrete need appears, for example many workers on several machines or a backtest job queue.

Still open for a multi-process future: a shared per-terminal MRPC rate limiter, and moving Telegram discovery/history import behind the telegram process so Telegram can leave the API process.

## Increment 4 (this change set)

| # | Item | Status |
|---|---|---|
| 4.1 | Async backtest jobs (`BACKTEST_JOBS_ENABLED`, `backtest-worker` role): atomic claim, heartbeat, stale recovery, timeout, per-customer limit, provenance. Reuses the existing `StrategiesService.backtestReport` engine, including its spread/commission/slippage inputs | done (off by default) |
| 4.2 | Credential key rotation: previous keys accepted for reading, `scripts/rotate-credentials.cjs` (dry run / `--apply`), warning when no key is set | done |
| 4.3 | Trading audit log (`tradingAuditLogs`, secrets redacted) + customer/admin read endpoints | done (**on by default**) |
| 4.4 | 72-hour soak procedure (`soak-test.md`) and read-only `scripts/soak-monitor.cjs`; `/health` reports memory | procedure and tool done; **the 72-hour run itself is not done** (needs staging + demo accounts) |
| 4.5 | Customer invoices, yearly plans, additional-account charges | **not started**: needs business decisions (below) |

Invoices and yearly plans change what customers are charged, across four payment gateways and the manual UPI flow. They need decisions first:
- Yearly price per plan (discount?) and whether yearly renews automatically on Stripe.
- Invoice legal details: seller name/address, GSTIN, tax rate, invoice number series (gap-free per financial year?), currency (USD and/or INR).
- Price of an additional MT5 account, pro-rating mid-period, and what happens to the extra account at expiry. Positions are never closed automatically.

TP1/TP2/TP3 results come from the existing engine (`exitMode`: `TP1`, `TP2`, `TP3` or `ALL`); the job passes the body through unchanged. Dataset provenance is stored per job.

## Owner console, phase 1: API (this change set)

Agreed with the owner: a standalone Telegram Auto-Trade plan; Telegram auto-trade as an add-on on other plans; free trial = Starter + Telegram auto-trade for 1 day; revenue from manual UPI only; owner console on web and mobile.

| # | Item | Status |
|---|---|---|
| O.1 | Flexible plan catalog (any plan id, `kind` plan/add-on, `featureAccess`); hidden `telegram` plan and `telegram_addon` add-on | done |
| O.2 | Plan edits no longer reset on restart | done (bug fix) |
| O.3 | Add-ons on subscriptions: buy by UPI (1 month, extends), owner grant/revoke, 1-day Telegram trial for new trials | done |
| O.4 | Plan-based access (`PLAN_FEATURE_ACCESS`, off by default): route guard plus Telegram/Fusion execution gate | done |
| O.5 | Owner API: overview, customers, subscription edits (extend, limits, plan), add-ons, plans, order intents; all audited | done |
| O.6 | UPI approve/reject made atomic | done |
| O.7 | Web owner console + plan locks in customer UI | built; typecheck, next build and route smoke test pass; not yet clicked through in a browser with live data |
| O.8 | Mobile owner screens + plan locks | built; typecheck and Android bundle export pass; not yet run on a device with live data |
| P.1 | Telegram message parser templates: learn a group's format from a full message + selected lines; templates first, built-in parser as fallback; web UI with detect, per-line role, test box | built; unit specs, typecheck and web build pass; not yet run on a live group; no mobile UI |
| I.1 | Invoices / payment receipts (no GST, `TNA/<FY>/<seq>`): auto on UPI approval, ₹0 complimentary on owner grants, backfill on start; customer list + printable page + payment history (web and mobile); owner list, totals, CSV, seller settings; payment status filter | built; unit spec, typecheck and builds pass; not yet clicked through or tested with a real approval |
| L.1 | Loss guard: exit the whole position a set number of pips past entry before the SL, re-enter with the same lot/SL/TP when price comes back, repeat until the original SL or TP is touched (Telegram, Fusion, Manual, Auto-trade; web + mobile settings) | built; unit specs, typecheck and web build pass; not yet run on a demo account |

## Acceptance per increment

- `tsc -p tsconfig.build.json` passes.
- New unit tests pass; the pre-existing failing suites are listed unchanged (no new failures).
- Changed files and unresolved issues are reported.
