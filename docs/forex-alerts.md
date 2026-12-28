# Forex Strategies alerts

The Forex Strategies page (`/forex/strategies` on web, the Forex Strategies screen on mobile) lists every forex and
gold strategy of the backtest list: the engines from `/strategies/catalog` and the 6 candlestick patterns. It replaced
`/strategies` and `/candlestick-strategies`, which now redirect to it. Each strategy can send Telegram alerts, the same
way as India Index Strategies.

Code: `src/forex-alerts/`. Tests: `npm test -- src/forex-alerts`.

## Prices

Candles and live prices come from the owner's MT5 account: the super admin's connected MT5 accounts, paper first.
Without one, or when it fails for a symbol for a minute, free data takes over until MT5 answers again. The page shows
which one is used (`feedSource`: `MT5`, `FREE`, `OFF`). `FOREX_FREE_DATA=off` switches free data off.

| Symbol | Free live price | Free candles |
| --- | --- | --- |
| XAUUSD | Swissquote public quotes | Built here from the live price (see below) |
| EURUSD, GBPUSD, USDJPY | Swissquote, else Yahoo | Yahoo |
| BTCUSD | Yahoo (one price, no spread) | Yahoo |

- Yahoo's gold is the futures price and 10 minutes late, so it is never used for alerts.
- Gold is read every 5 seconds all the time and kept as 1-minute candles for 60 days (`forex_free_minutes`). The last
  closed candles read from MT5 are kept too (`forex_bar_snapshots`) and the own minutes continue them.
- A hole of more than 5 minutes (server stopped, no price) drops what is before it. Until there are enough candles the
  row shows "still being collected" and sends nothing.
- Free candles use the broker's server clock (`forex_feed_state`), so a change of source neither repeats nor skips a
  candle.
- Alerts found on free prices place no MT5 order.
- Both sources are public pages without a contract: they can change or stop, so they are only a reserve.

## What is sent

Paid group (the row's group, else the default group):

| Strategy kind | Messages |
| --- | --- |
| Engine (enters at market) | One `✅ ACTIVE` card with entry, SL, TP1, TP2. Then TP1, exit replies to it. |
| Candlestick (waits for a breakout or retest) | Signal card with "⏳ Waiting for entry", then an `✅ ACTIVE` reply when the entry triggers, then TP1 and exit replies. Cancelled if SL or the target comes first, or after 10 candles. |

- TP1 is the strategy's own TP1, else 1:1. It is a message only. The trade closes at TP2 or SL, or at the Friday close
  (20:45 UTC), with a `⏰ CLOSED · WEEK END` reply.
- Results are in pips. Lots are never shown in a message.
- Strategy parameters are the catalog defaults.

Free group (channel `freeChatId`, row `sendFree`):

- Only the entry, without SL or targets, once price is one step past it, with the premium link.
- Then a `🚀 <price> ++` reply at every further step until TP2, then `🎯 TARGET DONE`.
- A step is $2 (20 pips) for XAUUSD and 10 pips for pairs.
- Nothing is sent there on a stop loss.

The daily report (a pips picture) goes to the default group at 11:30 PM IST, Monday to Friday. It can be shown and
downloaded for any day on the page.

## MT5 trading

Candlestick rows can also place the order on one of the user's MT5 accounts when the entry triggers (`mt5AutoTrade`,
`accountId`, `lots`). Engines trade from the Auto trade page, as before.

## Moving the old candlestick alerts

On start, each candlestick config that was on becomes a forex alert row with the same group and MT5 settings, and is
switched off there (`forexAlertsMigrated: true`), so nothing is sent twice. This happens once per config.

## Moving auto trade's Telegram alerts

AI Auto trade used to send its own Telegram alerts (the trade strategy and its add-ons), shown on the TG alerts
watch page. On start, each such alert becomes a forex alert row (same group, the free group on, no MT5 trade), and the
session's Telegram alerts are switched off (`forexAlertsMigrated: true`). Auto trade keeps trading on MT5. A strategy
or symbol with no forex alert is only switched off.

Auto trade no longer sends signal alerts or its daily report, and its run mode is MT5 or off. The TG alerts watch page
was removed; `/telegram-alerts` redirects to `/forex/strategies`. `AUTO_TRADE_TELEGRAM_ALERTS=true` turns the old
alerts back on (a way back only).

## Plan

Receiving alerts needs the `candlestick` plan feature. Without it, the page can be looked at but alerts cannot be
added or switched on.

## Routes

All need a signed-in user; rows belong to that user.

| Method | Path | Body / notes |
| --- | --- | --- |
| GET | `/forex-alerts` | Overview: plan, feed, Telegram, channel, strategies and symbols, MT5 accounts, rows with stats, last 50 signals. |
| PUT | `/forex-alerts/channel` | `telegramChatId`, `freeChatId`, `premiumLink` (only the fields sent change). |
| POST | `/forex-alerts/settings` | `strategyId`, `symbol`, `timeframe` (minutes), optional `telegramChatId`, `sendFree`, `mt5AutoTrade`, `accountId`, `lots`. One row per strategy, symbol and timeframe. |
| PATCH | `/forex-alerts/settings/:id` | `enabled`, `sendFree`, `telegramChatId`, `mt5AutoTrade`, `accountId`, `lots`. |
| DELETE | `/forex-alerts/settings/:id` | Removes the row; its waiting signal is cancelled. |
| POST | `/forex-alerts/test` | Without `strategyId`: one test message. With it: every message of that strategy with made-up levels, and the free samples when a free group is set. |
| GET | `/forex-alerts/report/:day` | `YYYY-MM-DD` (IST day): totals, `png` (base64) and `filename`. |

## Settings

| Env | Effect |
| --- | --- |
| `FOREX_ALERTS_DISABLED=true` | The scanner does not run (it also does not run under `NODE_ENV=test`). |
| `TELEGRAM_BOT_TOKEN` | The bot that sends the alerts (same as India). |
| `TELEGRAM_CHAT_ID` | Group used for moved candlestick and auto trade alerts that had no group. |
| `AUTO_TRADE_TELEGRAM_ALERTS=true` | Auto trade sends its old Telegram alerts again (off by default). |
