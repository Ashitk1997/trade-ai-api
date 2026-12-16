# Architecture: Multi-Customer Trading Platform

State after Increment 1 (2026-12-12). For what existed before, see `architecture-audit.md`; for what comes next, `implementation-plan.md`.

## Tenancy model

| Concept in the brief | Implemented as |
|---|---|
| Customer | `users` document (`role: user`). `customerId` in new collections = `users._id` = `ownerId` in existing ones. |
| Broker account | `brokerAccounts` (unchanged). Any MT4/MT5 broker; credentials AES-GCM encrypted. |
| Persistent MRPC terminal | `terminalSessions`: one row per broker account (unique `brokerAccountId`). The MRPC terminal id inside it changes on every re-login. |
| Connected time | `terminalUsageSegments`: one row per continuous terminal lifetime. |
| Company MRPC costs | `companyWallets`, `mrpcRecharges`, `billingLedger`, `usageReconciliations`. |
| Customer revenue | Existing `subscriptions`, `billing_plans`, `payment_requests` (unchanged, never mixed with MRPC costs). |

Isolation: every customer-facing query filters by the caller's `users._id` (from the JWT). Admin routes are separate paths behind `AdminGuard`; money writes need `SuperAdminGuard`.

## Components added

```
src/modules/
  platform/         PlatformModule (global): LeaseLockService, ProcessRolesService, backoff, pagination
  terminals/        TerminalRegistryService  ← lifecycle events from BrokerAccountService
                    TerminalManagerService   ← lease-owned health checks + optional re-login
                    TerminalsService/Controller  /api/v1/terminals*, /api/v1/admin/terminals*
  company-billing/  CompanyBillingService/Controller  /api/v1/billing/*
src/brokers/terminal-lifecycle.port.ts      decoupled hook (same pattern as position-monitor.port)
src/billing/subscription-entitlement.util.ts  gate for new automated entries
src/telegram-group-signals/
  telegram-signal-edit.service.ts           edited-message history
  signals-v1.controller.ts                  /api/v1/signals/revisions
```

## Terminal lifecycle

```
customer Connect ──► BrokerAccountService.connect() ──► MRPC /ConnectEx|/Connect + /CheckConnect
                         │ (atomic claim: connectionStatus → CONNECTING)
                         └─► lifecycle.onConnected ──► terminalSessions: connected, desired=connected
                                                       terminalUsageSegments: open segment

every 30 s (leader only) TerminalManagerService.tick()
   ├─ sync: backfill sessions for accounts connected before the registry existed; mark removed/disabled
   ├─ for each CONNECTED account: /CheckConnect
   │     healthy        → heartbeat, segment.lastSeenAt, attempts = 0
   │     check_failed   → keep terminal; after N failures status = error
   │     not_found /
   │     unhealthy      → BrokerAccountService.markSessionLost() → segment closed
   │                      → status reconnecting (if auto-reconnect) or disconnected
   └─ if TERMINAL_AUTO_RECONNECT: for sessions desired=connected, no terminal, due:
         renew leader lease → BrokerAccountService.connect()   (same customer path)
         failure → attempts+1, nextReconnectAt = now + backoff(attempts) with jitter
         auth failure / attempts exhausted → status error, no further retries

customer Disconnect / credentials changed ──► lifecycle.onUserDisconnected ──► desired=disconnected
account deleted ──► lifecycle.onRemoved ──► status disabled
```

### Why MongoDB leases rather than Redis locks

Redis is not installed or used anywhere today. A MongoDB lease (`leaseLocks`) gives the same guarantees needed here (single leader, renewal, fencing token, expiry on the DB clock) with no new infrastructure. The lock is behind `LeaseLockService`, so a Redis implementation can replace it once Redis is deployed.

Duplicate-terminal protection is layered:
1. Only the lease holder runs the manager pass; the lease is renewed right before every re-login.
2. `BrokerAccountService.connect()` claims the account atomically (`DISCONNECTED|UNKNOWN → CONNECTING`); a second caller gets a conflict.
3. `brokerAccounts.terminalId` is unique.
4. `terminalUsageSegments` has a partial unique index: one open segment per account.

### India auto trade

The engine is a process of its own (`dist/india-worker.js`), not a `PROCESS_ROLES` role, so it never starts inside the forex process. See `india-auto-trade.md`.

### Process roles

`PROCESS_ROLES` (default `all`) names the logical roles a PM2 process carries. Since Increment 3 every background loop checks its role (`processHasRole` in `modules/platform/process-roles.ts`, or `ProcessRolesService` where DI is available):

| Role | What runs there |
|---|---|
| `api` | HTTP on `0.0.0.0` (a process without `api` binds `127.0.0.1`, for `/health` only), socket gateway, MRPC position streams (`PositionSyncService` bootstrap, coordinator stream start / post-trade sync) |
| `telegram` | Telegram live listener (GramJS), Telegram bot command polling |
| `execution-worker` | auto-trade strategy loops (`runEnabledSessions`, capital growth, daily reports), paper execution resume, order-intent reconciler |
| `position-worker` | Telegram trailing SL, Telegram profit protect, manual profit protect, account daily min-profit monitor |
| `signal-worker` | candlestick and India candlestick scanners, Fusion agent schedulers (alerts, market data, news, calendar), economic news sync and alerts |
| `terminal-manager` | terminal manager (or the legacy terminal monitor) |
| `billing-worker` | MRPC low-balance alerts |
| `backtest-worker` | reserved; nothing uses it yet |

Startup seeds and duplicate cleanups (billing plans, strategy library, news settings, Fusion journal/alerts cleanup) still run in every process; they are idempotent upserts. The news settings seed was the one find-then-create race found when two processes started on an empty database, and it now tolerates a concurrent insert.

## Subscription expiry

With `SUBSCRIPTION_GATE_AUTOMATION=true`, `TelegramGroupSignalExecutionService.executeWithTargets()` (shared by Telegram auto-trade and Fusion alerts) refuses new entries for `past_due`, `canceled` or ended-starter subscriptions, notifies the customer, and records the reason. Nothing else is affected: trailing SL, profit protection, TP ladders, manual close and terminals keep working. A billing lookup failure lets the entry through (fail-open) and is logged.

Not yet gated: strategy auto-trade (`auto-trade`), candlestick/range/zone strategies. They already enforce plan limits when enabled (`assertCanEnableStrategy`).

## Telegram edits

With `TELEGRAM_EDIT_TRACKING=true`, the listener also arms GramJS `EditedMessage`. Each edit is stored in `telegram_signal_revisions` (append-only, unique per edit date), classified (`became_signal`, `signal_modified`, `signal_invalidated`, `no_trading_change`, `not_a_signal`), and the customer is notified when trading-relevant. **Edits never place, modify or close orders.** The original ingest record is not rewritten.
