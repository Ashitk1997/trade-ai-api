# TradeAI Pro API: Architecture Audit (Phase 0)

Audit date: 2026-12-12. Scope: `trade-ai-api` at commit `b65b231` (working tree clean at start).

This document records what the code does today. It was written by reading source, not from intent.
Where the multi-customer brief assumed something that is not in the code, this is called out under
**Brief vs. reality**.

---

## 1. Brief vs. reality (read this first)

| Brief assumed | Actual state in code | Consequence |
|---|---|---|
| "Redis / BullMQ (inspect existing implementation)" | **No Redis, no BullMQ, no ioredis** anywhere in `package.json`, `src/`, `scripts/`, `.env*` or PM2 config. | There are no durable queues today. Queueing is in-process (`AccountExecutionQueue`, `TerminalRequestGate`). Adding BullMQ needs a Redis server on the Linux host first. |
| "MRPC Node.js SDK (integration already working)" | **No MRPC SDK package is installed.** The integration is a hand-written REST client (`fetch`) against `https://mt5.mrpc.pro` / `https://mt4.mrpc.pro`, plus raw WebSocket streams (`ws`) against `wss://mt5.mrpc.pro/<Stream>`. | "SDK methods" below means the REST endpoints and WS streams this code already calls. No other endpoint was assumed. |
| "PM2 multiple processes" | `ecosystem.config.cjs` runs **one** process, `trade-ai-api`, `instances: 1`, `exec_mode: fork`. | Every background loop (Telegram listener, terminal monitor, position streams, schedulers) runs inside the API process. Splitting processes requires role gating first, or listeners will duplicate. |
| "Customers" | There is no separate customer entity. A **customer is a `users` document** (`role: 'user'`). Every tenant-owned collection is keyed by `ownerId` / `userId`. | New code should reuse `users` + `ownerId`, not create a parallel `customers` collection. |
| "Swagger documentation" | `@nestjs/swagger` is not installed; no API docs are generated. | Needs a new dependency (`@nestjs/swagger@12.x` is peer-compatible with Nest 12). |
| "/api/v1/... routes" | No global prefix and no versioning. Routes are `/brokers/accounts`, `/positions`, `/billing`, … | New versioned routes can be added under a literal `api/v1/` path without moving existing routes. |

## 2. Runtime and tooling

- Node 24.14, TypeScript 5.9, NestJS **12.x** (ESM packages), Mongoose 9, `ws` 8, `telegram` (GramJS) 2.26.22, socket.io 4.
- `strictNullChecks` + `noImplicitAny` are on, full `strict` is not.
- Build: `nest build` → `scripts/prepare-release.mjs` produces `release-api/`. PM2 runs `release-api/dist/main.js`.
- Throttling: global `ThrottlerGuard` (env `THROTTLE_TTL_SECONDS`, `THROTTLE_LIMIT`).
- Health: `GET /health` reports Mongo state only.

### Baseline quality gates (before any change in this effort)

| Gate | Result |
|---|---|
| `tsc --noEmit -p tsconfig.build.json` (production sources) | **passes** |
| `tsc --noEmit -p tsconfig.json` (includes specs) | **1 error**: `telegram-profit-protect.monitor.spec.ts:42` constructor arity (pre-existing). |
| `jest` | **19 of 111 suites fail, 6 of 368 tests fail** (pre-existing). |

Root cause of most suite failures: NestJS 12 ships ESM (`@nestjs/common/index.js`, `@nestjs/jwt`, `@nestjs/config`), and `ts-jest` runs CommonJS, so any spec that imports a Nest package fails to load ("Must use import to load ES Module"). The 6 failing assertions are in MetaRPC tick/SSE specs, MTF trend ladder, Telegram auto-trade targets and gold price rounding. None are caused by this effort.

**Implication for new tests:** until the Jest/ESM setup is fixed, new critical logic is written as pure functions (no Nest imports) so it can be unit-tested. This matches the existing `*.util.ts` + `*.util.spec.ts` pattern.

## 3. Module inventory

`app.module.ts` imports 18 feature modules: Auth, Brokers, AutoTrade, Strategies, Risk, Execution, RangeTrading, Billing, Admin, ZoneBasket, TelegramGroupSignals, News, MrpcScalpAnalysis, Notifications, FusionAgent, CandlestickStrategies, IndiaCandlestickStrategies, Positions. 571 source files.

## 4. MRPC (MetaRPC) integration: confirmed capabilities

All calls go through `MetaRpcHttpClient.get()` (`src/brokers/metarpc-http.client.ts`): `GET`, headers `APIKey` (from `META_RPC_API_KEY`) and `id` (terminal id), JSON envelope `{ data, error: { errorCode, errorMessage, properties[] } }`.

### REST endpoints actually used (`src/brokers/metarpc-adapter.ts`)

| Endpoint | Adapter method | Purpose |
|---|---|---|
| `/ConnectEx` (cluster) / `/Connect` (host+port) | `connect()` | Opens a **new** terminal; returns `terminalId`. |
| `/CheckConnect` | `checkConnect()` | `isAlive`, `apiIsAlive`, `terminalIsConnectedToMtServer`, `errorMessage`. |
| `/Disconnect` | `disconnect()` | Closes the terminal. |
| `/OrderSend` | `orderSend()` | Market/pending order; returns `returnedCode` (10009 = done), `order`, `deal`, `volume`, `price`. |
| `/OrderClose` | `orderClose()` | Full/partial close by ticket. |
| `/OrderModify` | `orderModify()` | SL/TP/price modify. |
| `/OpenedOrders` | `openedOrders()`, `listPositions()`, `listPendingOrders()` | Open positions + pending orders. |
| `/PositionsHistory` | `tradeHistory()` | Closed trades (paged). |
| `/SymbolInfoTick` | `symbolInfoTick()` | Bid/ask fallback. |
| `/SymbolParamsMany` | `symbolSpecification()` | point, tick size/value, contract size, volume min/max/step. |
| `/PriceHistory` | `priceHistory()` | OHLC bars (dedicated rate-limit lane, 90 s timeout). |
| `/AccountSummary` | `accountSummary()` | balance, equity, margin, currency, `marginMode` (HEDGING/NETTING). |

### WebSocket streams actually used

| Stream | Where | Notes |
|---|---|---|
| `OnSymbolTick` | `metarpc-live-ticks.service.ts` | Shared live ticks, falls back to `/SymbolInfoTick`. |
| `OnTrade`, `OnTradeTransaction`, `OnPositionProfit`, `OnPositionsAndPendingOrdersTickets`, `OnConnectState` | `positions/mrpc-websocket.service.ts` | One bundle per broker account; per-stream reconnect with exponential backoff (2 s → 60 s, **no jitter**). |

### Error codes handled

`TERMINAL_NOT_FOUND` / `TERMINAL_INSTANCE_NOT_FOUND` → `MetaRpcTerminalNotFoundError`; `TERMINAL_RATE_LIMIT_EXCEEDED` (pauses the terminal lane); `BROKER_SERVER_NOT_FOUND`; `CONNECT_EX_INVALID_LOGIN_ERROR`; `TERMINAL_SCRIPT_NOT_POLLING`; `TERMINAL_API_NOT_RESPONDING`; `COMMAND_TIMEOUT_EXCEEDED`; `MQL5_SIDE_ERROR` variants.

### Not available from the code (do not assume)

- **No endpoint for MRPC account balance, credits, usage or invoices** is called anywhere. Company MRPC billing therefore cannot read the provider balance automatically; provider figures must be entered by an admin (or added later once the provider documents such an endpoint).
- No "reconnect existing terminal" endpoint is used. Reconnect = `Connect/ConnectEx` again, which creates a **new terminal id**, then `Disconnect` the old one. Each reconnect may therefore have a billing effect on the provider side.
- No per-order client id/idempotency field is sent to `/OrderSend`; dedupe relies on `comment` + `magicNumber` matching during reconciliation.

## 5. Terminal / connection management today

- The terminal is **not** a separate entity. `brokerAccounts` holds `terminalId` (unique sparse index), `connectionStatus` (`DISCONNECTED | CONNECTING | CONNECTED | DEGRADED | UNKNOWN`), `keepSession`, `lastCheckedAt`, `lastConnectionError`.
- One account ↔ one terminal is enforced by the unique `terminalId` index and `detachTerminalFromOtherAccounts()`.
- `BrokerAccountService.connect()` claims the account with an atomic `findOneAndUpdate` to `CONNECTING` (prevents two concurrent connects **within one Mongo**), verifies with `/CheckConnect`, then disconnects the previous terminal id if it changed.
- `TerminalMonitoringService` runs every 30 s in-process → `monitorConnectedAccounts()` checks up to 100 `keepSession` accounts (skip if checked < 90 s ago). On a dead terminal it **marks the account DISCONNECTED and sets `keepSession=false`; it deliberately does not re-login** ("no background re-login"). Transient check failures keep the session.
- No reconnect attempts counter, no backoff for re-login, no heartbeat timestamp distinct from `lastCheckedAt`, no record of connected time.
- No cross-process ownership: running two API processes would run two monitors and two sets of WS streams per terminal.

## 6. Telegram (GramJS)

- Per-customer MTProto sessions (`telegram_user_links`), client per owner (`TelegramMtprotoClientService`).
- `TelegramGroupListenerService` arms `NewMessage` and `DeletedMessage` handlers for up to 50 linked owners, re-arms every 45 s after client swaps. **Edited messages are not handled** (GramJS 2.26.22 does ship `EditedMessage`).
- Ingest: `telegram_ingested_signals`, unique `(ownerId, groupId, messageId)`; raw message stored; parser `parse-telegram-group-signal.util.ts` (BUY/SELL, SL, TP1..n); reply-based follow-ups; rejected messages are stored with a reason.
- Execution: `TelegramGroupSignalExecutionService.maybeExecuteLive()` → multi-account targets, smart orders, trailing SL, profit protect, TP ladders.
- Signals are scoped to the owner who monitors the group. There is **no fan-out of one signal source to many customers**; each customer listens with their own session.
- Duplicate protection: the unique index plus a `findOne` pre-check.

## 7. Execution

- `executionJobs` collection with a proper state machine (`pending → sent → acknowledged → filled | rejected | failed | unknown | reconciled`), unique `executionId` and unique `(accountId, signalId)`.
- `AccountExecutionQueue`: in-memory per-account promise chain (serialises orders per account inside one process).
- `reconcile-order.ts`: after an unknown outcome, matches broker open orders + history by `magicNumber`/symbol/direction/comment before deciding; a new order is refused while a previous attempt is unconfirmed. This is the right pattern and is reused.
- Telegram / auto-trade / fusion paths place orders through `BrokerAccountService.placeOrder()` directly, not through `executionJobs`.

## 8. Positions

- `positions` (unique `(accountId, ticket)`), `pendingOrders`, `positionEvents`, `accountSyncLogs`.
- WS stream processor + periodic reconcile (`PositionSyncService`), socket.io gateway for live UI.
- Hedging vs netting is read from `/AccountSummary.marginMode`; Smart Order requires HEDGING.

## 9. Risk

`risk-engine.ts` (pure) + `RiskValidationService`; per-account controls (`tradingMode`, `liveTradingEnabled`, `tradingAllowed`), daily min-profit guard, symbol spec volume rounding (`symbol-spec.ts`, `close-volume.util.ts`).

## 10. Billing / subscriptions (customer side only)

- `subscriptions` (one per user: `planId starter|pro|nexus`, `status trialing|active|past_due|canceled`, `currentPeriodEnd`, `mt5AccountLimit`, `activeStrategyLimit`).
- `billing_plans`, `payment_requests` (manual UPI), gateways: Razorpay, Cashfree, PayU, Stripe (checkout, portal, webhook with raw body).
- Limits enforced: `assertCanAddBrokerAccount`, `assertCanEnableStrategy`.
- **Not enforced:** an expired subscription does not stop Telegram/auto-trade automated entries.
- **No company-side MRPC cost tracking** exists (no wallet, ledger, recharge history, usage).

## 11. Security

- Broker passwords AES-GCM encrypted at rest (`CredentialEncryptionService`, key `BROKER_CREDENTIAL_ENCRYPTION_KEY`, `select: false`).
- MRPC API key from env only; error messages redact API key, terminal id and query values.
- JWT auth guard; `AdminGuard` (admin|super_admin) and `SuperAdminGuard`; `admin_audit` collection.
- Ownership: services consistently filter by `ownerId` (`findOwned`).
- Gaps: no key-rotation path for the credential key; MRPC key appears in WS query string (`apikey=`) as well as headers, so it can reach proxy access logs.

## 12. Files to reuse (do not duplicate)

| Concern | Reuse |
|---|---|
| MRPC calls | `MetaRpcConnectionService`, `MetaRpcHttpClient`, adapters |
| Connect / disconnect / place / close / modify | `BrokerAccountService` |
| Credential crypto | `CredentialEncryptionService` |
| Live streams | `MrpcWebSocketService`, `TerminalStreamRegistry`, `MetaRpcLiveTicksService` |
| Execution idempotency + reconciliation | `executionJobs`, `reconcile-order.ts` |
| Signal parsing | `parse-telegram-group-signal.util.ts` |
| Positions | `positions/*` |
| Subscriptions / plans / payments | `billing/*` |
| Auth / roles / audit | `auth/*`, `users/user-role.ts`, `admin/admin-audit.schema.ts` |

## 13. Breaking-change risks

1. **Running more than one process** without role gating duplicates Telegram handlers (double ingest attempts), WS streams (MRPC rate limits) and monitors.
2. **Auto re-login** changes provider cost (a new terminal per reconnect) and contradicts the current "no background re-login" policy, so it must be opt-in.
3. **Subscription gating of automation** stops trading for users whose subscription is `past_due`; mis-synced statuses would stop paying users. Must be opt-in and announced.
4. Moving existing routes under `/api/v1` would break the web and mobile clients; new routes are added alongside instead.
5. Introducing Redis makes Redis a hard runtime dependency; it must stay optional until the server has it.
