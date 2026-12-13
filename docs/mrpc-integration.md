# MRPC Integration

## What the integration is

There is **no MRPC SDK package** in this project. MRPC is reached through:

- REST: `MetaRpcHttpClient` (`src/brokers/metarpc-http.client.ts`) → `https://mt5.mrpc.pro` / `https://mt4.mrpc.pro`, headers `APIKey` + `id` (terminal id).
- WebSocket streams: `wss://mt5.mrpc.pro/<Stream>` (`OnSymbolTick`, `OnTrade`, `OnTradeTransaction`, `OnPositionProfit`, `OnPositionsAndPendingOrdersTickets`, `OnConnectState`).

The full list of endpoints, adapter methods and handled error codes is in `architecture-audit.md` §4. Increment 1 added **no new MRPC calls**: the terminal manager uses only `/CheckConnect` and the existing `BrokerAccountService.connect()` (`/ConnectEx` or `/Connect`, `/CheckConnect`, `/Disconnect`).

## Rate limiting

Per-terminal request lanes (`TerminalRequestGate`): 320 ms between calls, 1 in flight, 32 queued; a separate lane for `/PriceHistory`. `TERMINAL_RATE_LIMIT_EXCEEDED` pauses the lane for the server's "retry after". The manager checks at most `TERMINAL_MANAGER_CHECK_CONCURRENCY` terminals at once (default 4); each check goes through the terminal's own lane.

## Terminal health semantics

| `/CheckConnect` result | Manager reads it as | Action |
|---|---|---|
| `isAlive && terminalIsConnectedToMtServer` | healthy | heartbeat |
| answered, not alive or not connected to the MT server | unhealthy | release terminal; re-login if allowed |
| `TERMINAL_NOT_FOUND` / `TERMINAL_INSTANCE_NOT_FOUND` | not found | release terminal; re-login if allowed |
| timeout, network error, other errors | transient | keep terminal; `error` status after `TERMINAL_MAX_TRANSIENT_FAILURES` |

## Re-login and cost

MRPC has no "resume terminal" call in this code. A re-login calls `/ConnectEx` again, which creates a **new terminal id**; the old one is disconnected. If the provider bills per terminal created or per terminal lifetime, every re-login costs money. That is why `TERMINAL_AUTO_RECONNECT` is off by default and failed re-logins back off exponentially (15 s base, 30 min cap, ±50 % jitter, 20 attempts by default). Authentication failures (`invalid login`, `BROKER_SERVER_NOT_FOUND`) are never retried.

## Non-idempotent calls (Increment 2)

`/OrderSend` and `/OrderClose` are sent **once**. Before Increment 2, `MetaRpcHttpClient` retried any request after a network error or an unreadable response body, so an order the broker had already accepted could be sent a second time.

Now, when either call fails at the transport level or its body cannot be read, the client throws `MetaRpcUnknownOutcomeError` (HTTP 503 to API callers). The broker may or may not have executed it. Read-only calls still retry once.

What happens next:

| Caller | Recovery | If not confirmed |
|---|---|---|
| Telegram signal execution | waits 2.5 s, reads fresh positions and pending orders, and looks for exactly one row with the comment `TG-<messageId>` and the same symbol, side and volume, excluding tickets already recorded | the target is marked failed with "outcome unknown … NOT resent" |
| `closePosition` with full volume | waits 1.5 s and reads fresh positions; if the ticket is gone, the close is reported done (`CONFIRMED_BY_POSITION_LOOKUP`) | the 503 is raised; nothing is resent |
| `closePosition` with partial volume, manual orders, auto-trade orders | none | the 503 is raised; nothing is resent |

With `TELEGRAM_ORDER_INTENTS=true` (Increment 3), each Telegram order is also recorded in `telegramOrderIntents` before it is sent. A background reconciler repeats the comment lookup for orders left `sending` (process crash) or `unknown`, for up to 10 minutes, or 24 hours if the broker cannot be read. It only reads broker state.

A monitor that retries a close on its next tick still re-reads positions first, so a closed ticket is not closed twice.

## Broker symbol mapping (Increment 2)

Each broker account can set `symbolMap` (canonical → broker symbol, up to 100 entries) and `symbolSuffix` (up to 8 characters, e.g. `m` for `XAUUSDm`). An explicit map entry wins over the suffix; a symbol that already ends with the suffix is left alone. Mapping is applied in Telegram signal execution, the Telegram trail-SL monitor and the profit-protect monitor. Other paths (manual orders, auto-trade strategies) send the symbol as given. Auto-trade sessions intentionally stay unmapped: a session's `symbol` is already the broker's name, because the same value is used to load candles from the terminal.

## Known limitations

1. **No provider balance or usage API** is known to this code, so company billing relies on admin-entered provider figures. If the provider documents one, add it to `MetaRpcAdapter` and feed `recordProviderBalance` automatically.
2. **No client order id** is sent to `/OrderSend`. See "Non-idempotent calls" below for how an unknown outcome is handled.
3. The MRPC API key is also sent as the `apikey` query parameter on WebSocket URLs (`mrpc-websocket.service.ts`), so it can appear in proxy access logs. Headers are already sent; test whether the provider accepts header-only auth before removing the query parameter.
4. Health checks are per terminal; at 1000 terminals with the default 30 s interval and concurrency 4, a pass takes roughly `1000 × ~0.5 s / 4 ≈ 2 min`. Raise concurrency or shard terminals across lease holders before that scale.
