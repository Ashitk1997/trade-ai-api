# Testing

## Loss guard in dollars

Run date: 2026-12-13. Pure logic only; no broker, no money.

| Gate | Result |
|---|---|
| API `tsc --noEmit` (build + spec configs) | pass / pass |
| `loss-guard.util` spec (legacy rows stay pips, $1 default, $→price from tick value for gold and EURUSD, levels BUY/SELL, no tick value = no action, SL inside the buffer) | pass |
| Full Jest | 125 suites pass / 7 fail; 585 tests pass / 8 fail (the same 8 pre-existing failures) |
| Web `tsc` + `next build` | pass / pass |
| Mobile `tsc` | only the 4 known errors |

Not yet done: a demo run checking the real tick value from MetaRPC (gold, BTCUSD, an FX pair) and one exit/re-entry cycle.

## Daily profit lock

Run date: 2026-12-13. Pure logic only; no broker, no money.

| Gate | Result |
|---|---|
| API `tsc --noEmit` (build + spec configs) | pass / pass |
| `account-daily-min-profit.util` spec (loss day untouched, arming, trailing peak, unlimited profit, close-all at the lock, stays locked, gap into loss, giveback never lowers the lock, order block, IST day) | pass |
| Full Jest | 125 suites pass / 7 fail; 582 tests pass / 8 fail (the same 8 pre-existing failures) |
| Web `tsc` + `next build` | pass / pass |
| Mobile `tsc` | only the 4 known errors |

Not yet done: a run on a demo account (arm, trail, hit, close-all, next-day reset) and the web/mobile forms on a device.

## Invoices

Run date: 2026-12-12. No real payment was made; nothing was clicked in a browser or on a device.

| Gate | Result |
|---|---|
| API `tsc --noEmit` (build + spec configs) | pass / pass |
| New spec `invoice.service` (FY numbering, idempotent UPI invoice with seller copy, complimentary next number, viewer access) | pass |
| Full Jest | 125 suites pass / 7 fail; 575 tests pass / 8 fail (the same 8 pre-existing failures) |
| Web `tsc --noEmit` + `next build` | pass / pass |
| Mobile `tsc --noEmit` | only the 4 known errors in untouched files |

Not yet done: approve a test UPI payment and open the invoice; print to PDF; owner filters, CSV and seller form; mobile screens on a device.

## Telegram message parser templates

Run date: 2026-12-12. No Telegram, broker or money was used.

| Gate | Result |
|---|---|
| API `tsc --noEmit` (build + spec configs) | pass / pass |
| New specs: `telegram-parser-template.util` 8, `telegram-parser-template.service` 4 | **12 / 12 pass** |
| Full Jest | 124 suites pass / 7 fail; 569 tests pass / 8 fail (the same 8 pre-existing failures) |
| Web `tsc --noEmit` + `next build` | pass / pass |

What the specs prove (using a real alert with a "BUY 2 / SELL 1" header, Risk and Scores lines):
- The selected lines teach entry, SL and one TP rule; the sample reads as BUY 47787, SL 47685, TP 47889/47991/48093.
- The same template reads a SELL message with other prices and a fourth TP, and a zone entry.
- The default symbol is used only when the message has none; BUY/SELL is refused when unclear.
- Wrong geometry is rejected, not guessed. A role chosen by the user overrides the guess.
- Group templates win over "all groups" ones; other groups' templates are ignored; the built-in parser is the fallback; the template's reason is reported when both fail.

Not yet done: a live run with a real group, and a click-through of the web UI. No mobile UI.

## Loss guard (early exit before SL + re-entry)

Run date: 2026-12-12. No broker, MRPC or money was used; brokers are faked in the specs.

| Gate | Result |
|---|---|
| API `tsc --noEmit` (build + spec configs) | pass / pass |
| New specs: `loss-guard.util` 13, `telegram-loss-guard.monitor` 5, `manual-loss-guard.monitor` 3, `auto-trade-loss-guard` 4 | **25 / 25 pass** |
| Full Jest | 122 suites pass / 7 fail; 557 tests pass / 8 fail (the same 8 pre-existing failures) |
| Web `tsc --noEmit` + `next build` | pass / pass |
| Mobile `tsc --noEmit` | only the 4 pre-existing errors in untouched files |

What the specs prove:
- Levels: BUY 4000, SL 3990, 30 pips on XAUUSD gives exit 3997; no level when there is no SL, the SL sits inside the buffer, or the pip size is unknown.
- The guard does nothing once the broker SL is already at or past the exit level.
- Re-entry needs the price back past the exit level for the whole wait and at least the wait since the exit; a dip resets the wait.
- The guard stops when the original SL (or TP) is touched while waiting.
- A failed re-entry is not retried; the owner is notified.
- Manual: a re-entered position is not swept by the same tick even when the broker list lags.

Not yet done: a run on a demo account (Telegram, Manual, Auto-trade, Fusion), and a click-through of the new web and mobile fields.

## Owner console, phase 3 (mobile)

- `npx tsc --noEmit` in trade-ai-mobile: no errors in new or changed files. 4 errors remain in files this work did not touch (`india-candlestick-strategies.tsx`, `india-candlestick-strategy.tsx`, `lib/candlestick-strategies.ts`, `lib/india-candlestick-strategies.ts`).
- `expo export --platform android`: bundle builds.
- `expo lint`: not run; the project has no ESLint config.
- Added: owner screens (dashboard, customers, customer detail, plans and access, UPI payments, MRPC cost), an Owner section in the drawer for super admin only, lock marks on gated drawer links and tabs (a locked tab or link opens Plan with the feature named), add-ons and a feature banner on the Plan screen.
- Mobile keeps these on the web console only: creating new plans and add-ons, recording MRPC recharges and reconciliations, Operations, Audit.
- Not yet done: a run on a phone (Expo Go or APK) against a live API as the owner and as a customer.

## Owner console, phase 2 (web)

- `npx tsc --noEmit` in trade-ai-web: pass.
- `next build`: pass; `/owner`, `/owner/[section]`, `/api/v1/[...segments]` and `/api/billing/addons` are in the route table.
- Smoke test on `next start` without a session: `/owner` and `/owner/plans` return 200 (sign-in panel), `/owner/bogus` returns 404, `/billing?feature=backtest` returns 200, owner and add-on proxies return 401.
- Server side, a signed-in user who is not `super_admin` is redirected from `/owner` to `/`; the API also enforces SuperAdminGuard.
- Not yet done: a manual click-through as the owner and as a customer against a running API with real data (plan locks, add-on UPI purchase, plan editor, customer detail actions).

## Owner console, phase 1 (API)

Run date: 2026-12-12. No broker, MRPC, Telegram, payment provider or money was used.

| Gate | Result |
|---|---|
| `tsc --noEmit` (build + spec configs) | pass / pass |
| Jest | 116 suites pass / 7 fail; 527 tests pass / 8 fail (the same 8 pre-existing failures) |
| Integration: plans, add-ons, access (`plans-access.integration.cjs`) | **12 / 12 pass** |
| Other integrations (backtests, roles, rotation, edit apply, order intents, terminal manager) | all pass |
| HTTP check, booted app with `PLAN_FEATURE_ACCESS=true` | **22 / 22 pass** (adds 3 owner/plan-access checks) |

What the plan checks prove:
- Start-up adds the hidden Telegram plan and add-on, and fills `featureAccess` on old rows; owner edits survive later starts.
- A new trial gets Telegram auto-trade for 1 day; afterwards only that feature ends.
- With enforcement off, everything is allowed.
- An add-on is sold only once it has a price and is visible.
- Two simultaneous approvals of one UPI payment activate it once; an add-on month extends from its current end, without duplicate rows.
- The standalone Telegram plan grants only Telegram features and expires like other monthly plans.
- Hiding a plan does not break its customers.
- Owner extend, limits, plan change and add-on grant/revoke work; Starter extends market days.
- The route guard blocks only enabling, allows turning off, and lets super admins through.
- Telegram and Fusion automated entries are gated by their own feature, and allowed if billing cannot be read.

```bash
INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_plans node scripts/integration/plans-access.integration.cjs
```

## Increment 4

Run date: 2026-12-12. No real broker, MRPC terminal, Telegram account or money was used.

| Gate | Result |
|---|---|
| `tsc --noEmit -p tsconfig.build.json` / `tsconfig.json` | pass / pass |
| Jest | 115 suites pass / 7 fail; 520 tests pass / 8 fail (the same 8 pre-existing failures; new: encryption rotation, audit sanitising, backtest job rules) |
| Integration: backtest jobs (`backtest-jobs.integration.cjs`) | **9 / 9 pass** |
| Integration: credential rotation (`rotate-credentials.integration.cjs`) | **4 / 4 pass** |
| Integration: process roles / order intents / edit apply / terminal manager | 21 / 21, 10 / 10, 11 / 11, 12 / 12 pass |
| HTTP check against the booted app (`BACKTEST_JOBS_ENABLED=true`, throwaway DB) | **19 / 19 pass**: adds trading audit (3) and backtests (1) |
| Soak monitor short run | flags a stopped process, a terminal in `error`; refuses a `prod` database |
| **72-hour soak run** | **not done**: needs staging and demo accounts (`soak-test.md`) |

What the backtest check proves:
- Two workers claiming at once never take the same job.
- An engine error or a timeout ends the job as `failed` with a message.
- A dead worker's job is requeued once, then failed.
- A late result from a worker that lost the job is discarded.
- A customer cannot read or cancel another customer's job.
- The fourth active job is refused, and a disabled server answers 503.
- In the booted app, a job runs from `queued` to `succeeded` through the real engine. With MRPC disabled, the report had no history provider.

What the rotation check proves:
- A dry run writes nothing.
- The script refuses to run without a current key.
- `--apply` moves values on a previous key, and base64-only values, to the current key. Only the new key is needed to read them afterwards. Values already on the current key are untouched.
- A value under an unknown key is reported by id and left as it is.
- No secret appears in the output.
- Not covered by an automated test: the conditional write that skips a value changed meanwhile.

Found while testing: the new schemas used `type: Types.ObjectId`, as the rest of the repo does. With Mongoose 9 that stores a string id given as a string, without casting it. The new collections now use `SchemaTypes.ObjectId`. The existing schemas were not changed; the code writes `ObjectId` instances there.

```bash
INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_backtests node scripts/integration/backtest-jobs.integration.cjs
INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_rotate node scripts/integration/rotate-credentials.integration.cjs
```

## Increment 3, part 2

Run date: 2026-12-12. No real broker, MRPC terminal, Telegram account or money was used.

| Gate | Result |
|---|---|
| `tsc --noEmit -p tsconfig.build.json` / `tsconfig.json` | pass / pass |
| Jest | 113 suites pass / 7 fail; 504 tests pass / 8 fail (the same 8 pre-existing failures) |
| Integration: process roles + listener leases (`process-roles.integration.cjs`) | **21 / 21 pass** |
| Integration: order intents / edit apply / terminal manager | 10 / 10, 11 / 11, 12 / 12 pass |
| **Two-process boot** (`api,telegram` + workers) on a throwaway DB | both healthy; API on `0.0.0.0`, worker on `127.0.0.1`; terminal-manager leader only in the worker; no errors in either log |
| HTTP check against the API process of the split | 15 / 15 pass |

What the role check proves: for each of the 13 loops, timers start with its role or with roles unset, and none start without the role. Auto-trade strategy loops and bot polling are split by role. The position coordinator opens no stream and runs no REST sync from a worker. Listener leases:
- Process A arms all sessions and process B arms none.
- When A's lease lapses, B arms that session and A disarms it.
- `refreshOwner` without the telegram role arms nothing.
- The cap limits armed sessions.

Found by the two-process boot: on an empty database both processes created the default news settings at once, and one process failed to boot with a duplicate-key error. Fixed.

```bash
INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_roles node scripts/integration/process-roles.integration.cjs
```

## Increment 3, part 1

Run date: 2026-12-12. No real broker, MRPC terminal, Telegram account or money was used. The broker was faked in every check.

| Gate | Result |
|---|---|
| `tsc --noEmit -p tsconfig.build.json` (production) | pass |
| `tsc --noEmit -p tsconfig.json` (with specs) | pass |
| Jest suites | 112 pass / 7 fail / 119 |
| Jest tests | 502 pass / 8 fail / 510 (the same 8 pre-existing failures listed under Increment 2; none new) |
| Integration: order intents (real MongoDB) | **10 / 10 pass** |
| Integration: signal edit apply (real MongoDB) | **11 / 11 pass** |
| Integration: terminal manager + leases | 12 / 12 pass |
| HTTP check, booted with every new flag on | **15 / 15 pass** (adds order-intent isolation and edit settings) |

What the new checks prove:
- 10 concurrent attempts for one order target → exactly 1 recorded, 9 refused as duplicates.
- An intent stuck in `sending` is recovered from broker state by comment. Tickets of sibling intents are excluded, and the customer is notified.
- A missing order waits 10 minutes before `not_found`. An unreadable broker waits 24 hours before `unresolved`. Only the lease holder reconciles. A `settle` that lands during a lookup is not overwritten.
- The execution path records the intent before `placeOrder`. A duplicate or an intent write failure means no order is sent. Rejection, recovery and unknown outcomes are each recorded. With the flag off, nothing changes.
- Signal edits:
  - A tighter SL is applied once, and the broker TP is kept.
  - A repeated edit delivery is not applied again. A widened SL is never applied.
  - The TP moves only if it is unchanged since placement.
  - Entry/side edits, Smart Order rows and pending orders are skipped.
  - A server flag that is off or a customer who has not opted in means no change. A broker error is recorded as `failed`.

New run commands (after `npx tsc -p tsconfig.build.json --outDir .di-check-dist --incremental false`):

```bash
INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_intents node scripts/integration/telegram-order-intents.integration.cjs
INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it_edits   node scripts/integration/telegram-edit-apply.integration.cjs
```

## Increment 2

Run date: 2026-12-12. No real broker, MRPC terminal, Telegram account or money was used.

Jest now runs as `node --experimental-vm-modules node_modules/jest/bin/jest.js` (`npm test`). Node 24.9 or later is required, because Nest 12 is ESM and Jest needs `vm.SourceTextModule`; CI was moved to Node 24.

| Gate | Result |
|---|---|
| `tsc --noEmit -p tsconfig.build.json` (production) | pass |
| `tsc --noEmit -p tsconfig.json` (with specs) | **pass** (the pre-existing spec error is fixed) |
| Jest suites | **110 pass / 7 fail / 117** (Increment 1: 96 / 19 / 115) |
| Jest tests | **482 pass / 8 fail / 490** |
| Integration: terminal manager + leases (real MongoDB) | 12 / 12 pass |
| Integration: `/api/v1` over HTTP, booted with `SWAGGER_ENABLED=true` | 13 / 13 pass; Swagger UI 200, JSON lists all `/api/v1` routes and DTO schemas |

The 8 remaining failures are assertions in code this work did not change. They were hidden before because their suites could not load:

| Suite | Test | What fails |
|---|---|---|
| `auto-trade/auto-trade.service.spec` | paper bridge queues one job | `submit` is never called; the paper path now has extra conditions the spec does not set up |
| `strategies/backtest-report.spec` | $100 challenge plan filters | SL distance is 10, the spec expects 1 |
| `strategies/mtf-trend-following.strategy.spec` | ladder breakeven after TP1 | exit 2501, the spec expects 2500 |
| `strategies/metarpc-tick-stream.service.spec` | polling fallback | no poll event after 5 s |
| `brokers/metarpc-live-ticks.service.spec` | fallback and reconnect | the spec builds the connection service without its read cache |
| `auto-trade/auto-trade-risk.util.spec` | gold rounding | `roundPrice('XAUUSDm', 2650.126)` returns 2650.126 |
| `telegram-group-signals/telegram-auto-trade-targets.util.spec` ×2 | target resolution | results now include a `profitProtect` object the spec does not expect |

These need a decision from whoever owns that code: either the spec or the behaviour is out of date.

New tests in Increment 2:
- `brokers/broker-symbol.util.spec.ts`: map wins over suffix, idempotent suffix, validation, matching.
- `brokers/order-recovery.util.spec.ts`: exact comment match, ambiguity returns nothing, excluded tickets.
- `brokers/metarpc-http.client.spec.ts`: `/OrderSend` is not resent after a transport failure or an unreadable body; read-only calls still retry once.
- `brokers/broker-account.service.spec.ts`: a full close with an unknown outcome is confirmed by position lookup, or surfaces the error when the ticket is still open or the lookup fails. It is never resent.
- `telegram-group-signals/telegram-smart-order.spec.ts`: an unknown outcome recovers ticket 777 with one `placeOrder` call; nothing found means an error and no resend; mapped symbol `XAUUSDm` is used for quote and order.

## Increment 1

Run date: 2026-12-12. No real broker, MRPC terminal, Telegram account or money was used in any test.

### Results

| Gate | Before | After |
|---|---|---|
| `tsc --noEmit -p tsconfig.build.json` (production) | pass | **pass** |
| `tsc --noEmit -p tsconfig.json` (with specs) | 1 error (pre-existing spec) | same 1 error, none new |
| Jest suites | 92 pass / 19 fail / 111 | **96 pass / 19 fail / 115** |
| Jest tests | 362 pass / 6 fail | **395 pass / 6 fail** |
| Failing suites | 19 | the **same 19**; none new, none fixed |
| Integration: terminal manager + leases (real MongoDB) | n/a | **12 / 12 pass** |
| Integration: `/api/v1` over HTTP (real MongoDB, booted API) | n/a | **13 / 13 pass** |
| App boot with every new flag on (empty DB) | n/a | boots, all routes mapped, manager becomes leader, no pass errors |

The 19 failing suites fail before and after for reasons unrelated to this work: NestJS 12 ships ESM and `ts-jest` runs CommonJS, so specs that import `@nestjs/*` cannot load; plus 6 pre-existing assertion failures (MetaRPC tick/SSE, MTF ladder, Telegram auto-trade targets, gold price rounding). Fixing the Jest/ESM setup is planned for Increment 2.

Testing caught three real defects that were fixed before delivery:
1. Lease acquisition used `$expr` inside an upsert, which MongoDB rejects (the terminal manager could never become leader).
2. The standalone-MongoDB transaction fallback did not recognise the "does not support retryable writes" error (recharges and reconciliations returned 500 on a standalone server).
3. A reconciliation wrote its ledger debit before the uniquely-indexed reconciliation row, which could leave an orphan debit under concurrent requests without transactions.

### New unit tests (pure logic, run in Jest)

| File | Covers |
|---|---|
| `src/modules/platform/platform-primitives.spec.ts` | `PROCESS_ROLES` parsing; exponential backoff bounds and jitter |
| `src/modules/terminals/terminal-state.spec.ts` | Terminal state decisions (healthy, transient, lost, disabled), reconnect policy, auth-failure detection, connected-time accounting across month boundaries |
| `src/modules/company-billing/company-billing.util.spec.ts` | Cent rounding, balance estimate, low-balance flag, reconciliation variance/tolerance, subscription entitlement for automated entries |
| `src/telegram-group-signals/telegram-signal-revision.util.spec.ts` | The brief's two signal formats through the real parser; SL/TP edit diff; formatting-only edits; cancellation / became-signal classification |

### Integration checks (real MongoDB, faked MRPC)

`scripts/integration/terminal-manager.integration.cjs` — leases (one winner among 10 concurrent contenders, renewal, takeover after expiry, increasing fencing tokens, stale holder cannot renew), registry backfill, single leader across two managers, transient failures keep the terminal, lost terminal → release + new terminal + new usage segment, backoff respected, auth failures not retried, customer disconnect stops re-login, removed account stays disabled, one open usage segment under concurrent connects.

`scripts/integration/company-billing.http-check.cjs` — role enforcement (customer/admin/super admin), DTO validation, duplicate recharge reference, usage hours and cost per customer, reconciliation (variance, repeat month, future month, 4 concurrent requests → 1 success + 1 ledger debit), ledger totals, wallet estimate from a provider snapshot, customer terminal isolation, admin filters, audit log.

#### How to run

Both scripts **drop** the database they are given and refuse names other than `tradeai_it*` / `tradeai_di_check`.

```bash
cd trade-ai-api
npx tsc -p tsconfig.build.json --outDir .di-check-dist --incremental false
INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_it \
  node scripts/integration/terminal-manager.integration.cjs

# HTTP check: boot the compiled API on a throwaway DB with external integrations blanked, then:
MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_di_check PORT=4999 META_RPC_API_KEY= TELEGRAM_API_ID= \
  TELEGRAM_API_HASH= LLM_API_KEY= THROTTLE_LIMIT=1000 node .di-check-dist/main.js &
INTEGRATION_MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_di_check API_URL=http://127.0.0.1:4999 \
  node scripts/integration/company-billing.http-check.cjs
rm -rf .di-check-dist
```

## Brief's mandatory scenarios: status

| # | Scenario | Status |
|---|---|---|
| 1 | Connect 10 independent MT5 accounts | **Not run** (needs 10 demo accounts + MRPC) |
| 2 | Reconnect a disconnected terminal | Tested with faked MRPC (integration) |
| 3–5 | One signal → 10 customers, one failure | **Not built** (no signal fan-out yet; each customer listens with their own session) |
| 6 | Prevent duplicate orders | Telegram order intents (Increment 3, `TELEGRAM_ORDER_INTENTS`): unique intent before send, no blind retry, reconcile by comment. Tested with a faked broker (integration) |
| 7 | Modified Telegram signal | Recorded + classified; risk-reducing SL / unchanged TP applied for opted-in customers (Increment 3, `TELEGRAM_EDIT_APPLY`). Tested with a faked broker |
| 8–11 | Live positions, SL/TP modify, manual close, restart recovery | Existing features; not retested here |
| 12 | Backtesting | Existing engine, now also as async jobs (Increment 4). Tested (integration + HTTP) |
| 13 | Track terminal connected time | Tested (unit + integration + HTTP) |
| 14 | Reconcile MRPC billing | Tested (unit + HTTP) |
| 15 | Expire subscription safely | Gate logic unit-tested; not exercised end-to-end through a Telegram message |
| 16 | Prevent cross-customer access | Tested (HTTP) for terminals, billing, order intents, edit settings, trading audit and backtests |
| 17 | 72-hour demo run | Procedure and monitor ready (`soak-test.md`); **not run** |

Next manual step before enabling flags in production: run scenarios 1, 2 and 15 on **demo** accounts with `TERMINAL_MANAGER_ENABLED=true` on a staging copy.
