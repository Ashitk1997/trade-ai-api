# Deployment: Increments 1–3

## What changes on deploy with default settings

Nothing customer-visible. With every new flag at its default:

- Same single PM2 process, same routes, same legacy terminal monitor (no re-login), no subscription gate, no edit tracking.
- New, additive only: `/api/v1/*` routes, richer `/health`, and bookkeeping writes to `terminalSessions` / `terminalUsageSegments` whenever a broker account connects or disconnects (new collections; failures there are logged and never affect the broker flow).

No migration, backfill or new infrastructure (Redis is not required).

## Increment 2 changes that apply without a flag

- `/OrderSend` and `/OrderClose` are no longer retried after a network error or unreadable response. Callers get a 503 that says the order was not resent. This is intentional; see `mrpc-integration.md`.
- New dependency `@nestjs/swagger`; run `npm ci` on deploy. It is loaded only when `SWAGGER_ENABLED=true`.
- `npm test` needs Node 24.9 or later. The runtime itself is unchanged.
- Broker symbol mapping has no effect until an account sets `symbolMap` or `symbolSuffix`.

## Steps

```bash
# on the server, in the repo
cd trade-ai-api
npm ci
npm run build                     # nest build + prepare-release → release-api/
cd release-api && npm ci --omit=dev
pm2 reload ecosystem.config.cjs   # same single process as before
curl -s localhost:4000/health     # roles ["all"], terminalManager.enabled false
```

`ecosystem.config.cjs` needs no change for Increment 1.

## Rollout of the new behaviour (one flag at a time, demo accounts first)

1. **Terminal manager, no re-login**
   `TERMINAL_MANAGER_ENABLED=true` → reload. The legacy monitor stands down; health checks move to the manager. Verify `GET /api/v1/admin/terminals/status` shows `isLeader: true`, a recent `lastPassStartedAt`, no `lastPassError`, and that existing connected accounts appear as `connected`.
2. **Company billing**
   Set `ratePerTerminalHour` and `lowBalanceThreshold` (PATCH), record a provider balance snapshot, record past recharges. Compare `mrpc-usage` for the first full month with the provider invoice and reconcile.
3. **Auto re-login** (after checking how the provider bills re-logins)
   `TERMINAL_AUTO_RECONNECT=true`. Watch `reconnecting`/`error` counts and the provider dashboard for terminal creation.
4. **Subscription gate**
   Audit `subscriptions` for paying customers whose status is wrongly `past_due` first, then `SUBSCRIPTION_GATE_AUTOMATION=true`.
5. **Edit tracking**
   `TELEGRAM_EDIT_TRACKING=true` (record + notify only).
6. **Order intents** (Increment 3)
   `TELEGRAM_ORDER_INTENTS=true`. Every automated Telegram order is recorded before it is sent. If that write fails, the order is **not sent**, so check MongoDB health first. Watch `GET /api/v1/signals/order-intents` for `unknown`, `not_found` or `unresolved` rows.
7. **Apply signal edits** (Increment 3, after step 5 has run for a while)
   `TELEGRAM_EDIT_APPLY=true`. Nothing changes until a customer opts in with `PUT /api/v1/signals/edit-settings`. Try it with one demo customer first.

Roll back any step by unsetting its flag and reloading; no data cleanup is needed.

## Environment variables (new)

| Variable | Default | Effect |
|---|---|---|
| `PROCESS_ROLES` | `all` | Roles of this process. Keep `all` while running one process. |
| `TERMINAL_MANAGER_ENABLED` | `false` | Lease-owned terminal health checks (replaces the legacy monitor). |
| `TERMINAL_MANAGER_INTERVAL_MS` | `30000` | Pass interval (min 5000). Lease TTL = 3 × interval (min 30 s). |
| `TERMINAL_MANAGER_CHECK_CONCURRENCY` | `4` | Parallel `/CheckConnect` calls. |
| `TERMINAL_MAX_TRANSIENT_FAILURES` | `5` | Failed checks before status `error` (terminal kept). |
| `TERMINAL_AUTO_RECONNECT` | `false` | Re-login lost terminals the customer wants online. |
| `TERMINAL_RECONNECT_BASE_MS` | `15000` | First backoff delay. |
| `TERMINAL_RECONNECT_MAX_MS` | `1800000` | Backoff cap. |
| `TERMINAL_RECONNECT_MAX_ATTEMPTS` | `20` | Then status `error` until the customer reconnects. |
| `SUBSCRIPTION_GATE_AUTOMATION` | `false` | Refuse new automated entries for expired subscriptions. |
| `TELEGRAM_EDIT_TRACKING` | `false` | Record Telegram edits and notify customers. |
| `SWAGGER_ENABLED` | `false` | Serve Swagger UI and JSON. Protect the path if enabled in production. |
| `SWAGGER_PATH` | `api/docs` | Swagger UI path; JSON is served at `<path>/json`. |
| `TELEGRAM_ORDER_INTENTS` | `false` | Record automated Telegram orders before sending; block a second send; reconcile unconfirmed orders. |
| `TELEGRAM_EDIT_APPLY` | `false` | Apply SL/TP edits to open positions for customers who opted in. Needs `TELEGRAM_EDIT_TRACKING=true`. |
| `TELEGRAM_LISTENER_MAX_OWNERS` | `50` | Customers whose Telegram sessions one process listens to. |
| `TELEGRAM_LISTENER_LEASES` | `false` | One live listener per Telegram session across processes (MongoDB lease, 150 s TTL, renewed every 45 s). |
| `BROKER_CREDENTIAL_PREVIOUS_KEYS` | empty | Comma-separated old encryption keys, accepted for reading during a key rotation. |
| `TRADING_AUDIT_LOG` | **`true`** | Record write requests to broker accounts, auto-trade, Telegram signal settings and `/api/v1/signals` in `tradingAuditLogs` (secrets redacted). |
| `BACKTEST_JOBS_ENABLED` | `false` | Accept async backtest jobs (`/api/v1/backtests`); the worker runs in the `backtest-worker` role. |
| `BACKTEST_WORKER_CONCURRENCY` | `1` | Jobs run at once per worker process (max 4). Backtests are CPU-heavy: keep 1 on the API process. |
| `BACKTEST_JOB_TIMEOUT_MS` | `600000` | A job running longer fails with a message. |
| `SUPER_ADMIN_SEED_EMAIL` / `SUPER_ADMIN_SEED_PASSWORD` | empty | At start, create this super admin if no user has the email. An existing user is never changed (password and role stay). The password must meet the register rules; it is stored as a bcrypt hash and never logged. Remove the password from `.env` after the first login. |

## PM2 split (Increment 3, experimental)

The single process (`ecosystem.config.cjs`, `PROCESS_ROLES` unset) stays the supported setup. `ecosystem.split.example.cjs` runs two processes:

| PM2 app | `PROCESS_ROLES` | Port |
|---|---|---|
| `trade-ai-api` | `api,telegram` (+ `TELEGRAM_LISTENER_LEASES=true`) | 4000 on `0.0.0.0` |
| `trade-ai-workers` | `execution-worker,position-worker,signal-worker,terminal-manager,billing-worker` | 4001 on `127.0.0.1` |

The roles of each loop are listed in `architecture.md` → "Process roles". Never run more than one instance of either app.

Why Telegram stays in the API process: API routes (group discovery, history import) open the same GramJS session as the listener. A separate Telegram process would hold a second connection per session.

Before using the split in production, accept or address these limits:
1. **MRPC rate limiting is per process.** Each process has its own per-terminal request lane, so two processes can together exceed a terminal's rate. The client already backs off on `TERMINAL_RATE_LIMIT_EXCEEDED`, but expect occasional throttling during busy periods.
2. **In-memory caches are per process.** For example, a broker symbol-map change made through the API reaches worker monitors only after their 30-second cache expires.
3. **Live position updates come from the API process.** A close made by a worker monitor reaches the UI through the API process's MRPC stream, not through an immediate post-trade sync.

Tested on a throwaway database: both processes boot together, roles and the terminal-manager leader are reported correctly by `/health` on each, and the `/api/v1` HTTP check passes against the API process. No real broker or Telegram session was used.

Roll back by `pm2 delete trade-ai-api trade-ai-workers && pm2 start ecosystem.config.cjs`; no data changes are involved.

### Telegram listener capacity

One process listens to at most `TELEGRAM_LISTENER_MAX_OWNERS` customers (default 50, the previous hard-coded limit). Customers are taken in a fixed order, and a warning is logged once an hour when more customers are connected than the cap. **Customers beyond the cap get no live signals.** Raise the cap only after checking that the server can hold that many GramJS connections.

| `PLAN_FEATURE_ACCESS` | `false` | Plans and add-ons decide which features a customer may use (owner console → Plans). Off = everything allowed, as before. |

## Owner console, phase 1 (plans, add-ons, plan access)

Changes that apply without a flag:
- **Plan edits now survive a restart.** Before, every start reset Starter/Pro/Nexus to the default price and limits. Now start-up only adds missing plans and fills the new fields (`kind`, `featureAccess`). `npm run seed:billing-plans` still force-resets the three original plans: do not run it after editing them in the console.
- Two catalog rows are added, **hidden**: `telegram` (Telegram Auto-Trade plan) and `telegram_addon` (add-on for other plans). Customers see them only after the owner sets a price and makes them active.
- **New** free-trial customers also get the Telegram add-on for 1 day. Customers already on a trial are not changed.
- Approving a UPI payment is now a single conditional update: a double click cannot activate a plan twice. If activation fails, the request returns to pending.
- Approving an add-on payment adds one calendar month; an active add-on is extended from its current end.

With `PLAN_FEATURE_ACCESS=true`:
- Routes that start something return `403` with `code: "PLAN_FEATURE_REQUIRED"` when the plan lacks the feature: enabling Telegram auto-trade, Fusion MT5 auto-trade or strategy assignments, connecting Telegram, adding groups, bulk orders, backtests and candlestick configuration.
- Telegram and Fusion automated entries are skipped (with the customer notification) when the plan lacks `telegram_auto_trade` / `fusion_agent`, for example when the add-on has ended.
- Never blocked: closing positions, SL/TP changes, manual orders, cancel, disconnect, and turning anything off. Super admins are never blocked.
- A billing lookup failure allows the action and is logged (same policy as the subscription gate).

Rollout: check each plan's features in the console, then set `PLAN_FEATURE_ACCESS=true` and reload. Roll back by removing the flag.

Payment gateways (Stripe, Razorpay, Cashfree, PayU) still sell only Starter, Pro and Nexus. New plans and add-ons are sold through manual UPI.

## Increment 4 changes that apply without a flag

- **Trading audit log is on by default** (`TRADING_AUDIT_LOG=true`). Each non-GET request to the audited controllers adds one small row (secrets redacted, bodies capped). It is written after the response and never blocks or fails a request. There is no automatic deletion: to prune, run for example `db.tradingAuditLogs.deleteMany({ createdAt: { $lt: ISODate("<cut-off>") } })` once the retention period is decided. Set `TRADING_AUDIT_LOG=false` to stop recording.
- If `BROKER_CREDENTIAL_ENCRYPTION_KEY` is not set, the API now logs one warning at start. Behaviour is unchanged: values are stored base64-encoded, not encrypted. Set a key (see below) on any server holding real credentials.

## Credential key rotation

Broker passwords and Telegram sessions are encrypted with `BROKER_CREDENTIAL_ENCRYPTION_KEY` (AES-256-GCM). To rotate:

1. Back up the database.
2. Generate a key: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
3. In `.env`, set `BROKER_CREDENTIAL_PREVIOUS_KEYS=<old key>` and `BROKER_CREDENTIAL_ENCRYPTION_KEY=<new key>`. Reload (`pm2 reload`). The API now reads values under either key and writes new values with the new key.
4. Dry run: `node scripts/rotate-credentials.cjs`. It reports, per field, how many values are on the current key, on a previous key, unencrypted (base64), or cannot be decrypted with any configured key. It changes nothing.
5. Apply: `node scripts/rotate-credentials.cjs --apply`. Each write is conditional on the stored value being unchanged; a value the app saved meanwhile is reported as skipped and is already under the new key.
6. Dry run again. Every value must be on the current key. Then remove `BROKER_CREDENTIAL_PREVIOUS_KEYS` and reload.

A value that cannot be decrypted is under a key that is not configured. Do not remove old keys until it is understood. The script never prints a secret. Run it from the release folder: it uses the compiled `dist/`.

First-time encryption works the same way: set only `BROKER_CREDENTIAL_ENCRYPTION_KEY`, reload, then run the script. Unencrypted (base64) values are re-written encrypted.

## Async backtests

`BACKTEST_JOBS_ENABLED=true` turns on `/api/v1/backtests`. With one process, the job runs inside the API process: keep `BACKTEST_WORKER_CONCURRENCY=1`. With the split, add `backtest-worker` to the worker process roles. The existing synchronous `POST /strategies/backtest-report` is unchanged.

## Soak test

See `soak-test.md` for the 72-hour demo procedure and `scripts/soak-monitor.cjs`.

## Backups

Unchanged by this increment. The new collections are small; include them in the existing MongoDB backup. `billingLedger` and `mrpcRecharges` are financial records: keep them in backups with the same retention as `payment_requests`. `tradingAuditLogs` should be kept for as long as trading disputes can arise. `backtestJobs` can hold results of up to 12 MB each, so prune old jobs if backups grow.
