# India auto trade

Auto trade for Indian index options (NIFTY, BANKNIFTY, SENSEX). **Paper trading only: the code has no way to send a real order.**

## Processes

| Process | Runs | URL |
|---|---|---|
| `trade-ai-api` (`dist/main.js`) | `/india/*` routes, login, billing, forex | the API URL |
| `trade-ai-india-worker` (`dist/india-worker.js`) | India trade engine | none |
| one for each running backtest (`dist/india-backtest.js`) | started by the worker, ends by itself | none |

They talk only through the database `INDIA_DB_NAME` (default `trade_ai_india`, on the same MongoDB server). The MongoDB user must be allowed to read and write it. Either process can be restarted without touching the other.

Run one worker. If a second one is started by mistake it stands by: only the holder of the `india:engine` lease trades. After a crash a new worker takes over within 15 seconds. The page shows a warning while no worker is running.

## How a trade works

1. When an index candle closes, each running strategy checks the index chart for a setup (entry, stop loss, target).
2. When the index reaches the entry, the at-the-money option of the nearest expiry is bought: CE for a buy setup, PE for a sell setup.
3. The option is sold when the index reaches the stop loss or target, when the user closes it, or at 15:15 IST.

Prices are checked about once a second (Dhan's quote limit). Paper fills use the option's last traded price, and P&L is before brokerage and taxes. Strike, expiry and lot size come from Dhan's daily instrument file. There is no limit on trades or on daily loss.

Entry is a stop order (the index breaks through the entry) or, when the strategy asks for it, a limit order (the index comes back to the entry). A strategy can also have a first target: half is sold there and the stop moves to the entry.

The user gets a notification for each paper entry, first target and exit (`engine/trade-alert.service.ts`, sent by the API within about 5 seconds).

### Opening Range Retest

Code: `src/india/strategy/opening-range-retest.ts`. 5-minute candles, NIFTY, BANKNIFTY or SENSEX, buy and sell.

1. Range: high and low of 09:15 to 09:30.
2. Breakout: a candle closes beyond the range, and the one before it did not.
3. Retest: a later candle touches the level and closes beyond it again. A candle that touches it but closes inside is not a retest; the next candles can still be one.
4. Entry: a limit order at the range high (buy) or low (sell). It waits until 15:15.
5. Stop loss: the lowest low (buy) or highest high (sell) since the breakout candle, plus the SL buffer (suggested 0.1 point, 2 ticks).
6. Half is sold at 1:1, then the stop is at the entry. The rest is sold at 1:2. So lots must be 2, 4, 6…
7. One trade at a time, any number a day. After a trade a new breakout is needed.

The previous day's high and low do not affect trades. If one of the first three candles is missing, there is no trade that day.

### 15m Range Retest (50% SL)

Code: `src/india/strategy/opening-range-midpoint.ts`. Same range and candles as above, different entry, stop and target.

1. Breakout: a 5-minute candle closes beyond the 09:15 to 09:30 range, and the one before it did not.
2. Entry: at the first touch of the broken level after that, without waiting for a candle to close (limit order until 15:15).
3. Stop loss: the middle of the range (plus the SL buffer, suggested 0).
4. Target: 1:2. Everything is sold at once, so any number of lots works. (The previous swing as a nearer target was tried: a higher win rate but a worse result on all three indices.)
5. One trade at a time, any number a day, each after a new breakout.

### 15m Range + PDH/PDL Retest (1:5)

In the same file. Like the strategy above with two differences: it buys only when the range high is above the previous day's high (sells only when the range low is below the previous day's low), and the target is 1:5, so most winners run until 15:15.

On BANKNIFTY it trades only on the day its options expire (now once a month; the trading day before when that is a holiday), live and in the backtest. `expiryDayOnly` in the strategy sets this. The engine takes the expiry from the broker's contract list, the backtest from `premium.ts`.

It was chosen on index data of 2022 to 2024 and checked on 2025 and 2026. The advantage is small and not proven with real option prices. `india.spec.ts` ("live and backtest") checks that the live engine makes the same trades as the backtest.

The backtest report shows the previous day's high and low for every trade of every strategy. They affect only the trades of the last strategy.

## Positions page

Web `/indian/positions`, app Indian Market → Positions, laid out like a broker's in three tabs (paper and live, with a
filter):

- Open positions: profit or loss now, the part still held at the engine's last option price plus the half sold at TP1
  (same sum as the live daily loss limit).
- Closed positions: trades closed today (IST) by default, or any days of the last year (yesterday, 7 or 30 days, this
  month, custom), filtered by index, strategy and profit or loss, with totals, a net P&L per day and 50 a page.
  Above the trades: net P&L, win rate, profit factor, average win and loss, best and worst trade, max drawdown, a daily
  net chart and totals per strategy and index (`insights`, over every matching trade, not only the page).
  Report (`engine/position-report.ts`), for the same filters: `GET /india/positions/history/export?format=pdf|csv`
  (base64 in JSON; the PDF is pages drawn by sharp as images, at most 600 trades, the CSV has all) and
  `POST /india/positions/history/telegram` (summary picture plus the PDF). Telegram goes only to a chat the user already
  set (India alerts default or strategy chat, or an MT5 auto-trade session chat: `GET /india/positions/report-chats`),
  so the bot never posts to someone else's group.
- Waiting for entry: setups not bought yet, never closed by the close buttons. Each can be cancelled
  (`POST /india/trades/:id/cancel`), or all on the paper/live filter (`POST /india/positions/cancel-waiting`); the
  strategy keeps running. A live buy order already sent is sold as soon as it fills (`exitRequested`).

HIGH: every trade keeps its best option price since the entry (`premiumHigh`, `$max` at each price, paper and live).
Open and closed rows show it with its points and the rupees on the whole quantity bought (`highPnl`, as if all of it
had been held to that price); the history adds HIGH P&L and missed profit (HIGH P&L − P&L) over the trades that have
one. Trades from before it was kept show none. Alerts show HIGH too (exit message, recent list, daily report); forex
alerts keep `priceHigh` in pips, and MT5 auto-trade journal rows keep `highPrice`/`highUsd` (Trade report).

Every row has its capital (entry premium × the whole quantity bought) and estimated brokerage and taxes
(`backtest/charges.ts`, today's rates; an open trade counts the sale at its price now), so a net P&L. Dhan's own charges
are not read (free plan). A waiting setup's capital uses the alert engine's estimated entry premium for the same setup,
when an alert row follows it, and the lot size from the broker's public instrument file; otherwise it is empty. The
P&L box shows today's gross, brokerage and net (open plus closed).

- `GET /india/positions`: `open`, `closed`, `waiting` and `summary` (`openTotals`, `closedTotals`, `day`).
- `GET /india/positions/history?from=YYYY-MM-DD&to=YYYY-MM-DD&mode=&underlying=&strategyId=&result=ALL|PROFIT|LOSS&page=`:
  closed trades of those IST days (clamped to the last 365), newest first; `summary` and `days` cover every match.
- `POST /india/positions/close` `{ which: 'PROFIT' | 'LOSS', mode?: 'ALL' | 'PAPER' | 'LIVE' }`: asks the engine to
  sell every open trade now in profit (or in loss), like the close button. The server decides from its own prices; a
  trade at exactly ₹0 or already closing is left alone. Live trades are sold with real orders.

## Trailing stop

Optional for every strategy, off by default, set when adding it (and for each strategy of a backtest). R is the distance from the entry to the strategy's stop. Once the index is `trailStartR` R in profit, the stop follows the best index price at `trailDistanceR` R behind and never moves back. `trailRemoveTarget` drops the target, so only the stop or 15:15 ends the trade. With TP1 (Opening Range Retest) half is still sold at TP1; the stop is then the entry or the trailing stop, whichever is further. The exit reason is `TRAILING_STOP` once the trailing stop is beyond the strategy's stop (or the entry after TP1).

Code: `nextTrailStop` in `engine/rules.ts`, used by the engine on every price and by the backtest at the end of each minute (the order of prices inside a minute is unknown). A trade keeps the settings it was made with. In a test on 2 years of index data (Dec 2024 to Dec 2026, all strategies and indices, calculated premiums) no trailing setting beat no trailing stop in both years; a stop close behind (0.5R) lost most. Check with a backtest before using it.

## Backtest

On the same page, for everyone who may use India auto trade. Code: `src/india/backtest/`.

- The worker starts each backtest as a process of its own, so live trades are not delayed. At most 2 run at a time, and 1 for each user. Nothing extra has to be deployed.
- One run can have several strategies and several indices over the same dates. The report compares them, best first, with a total (as if all had traded at the same time) and results by month. Points are never added over different indices. A strategy with fixed timeframes uses its own; each has its own SL buffer. The trades are in the collection `backtest_trades`, apart from the run. In rupees (Dhan) a run with many strategies and a long period can take long, because more option series are read.
- Setups, entry, exit and the 15:15 close use the live code (`strategy/`, `engine/rules.ts`), on one-minute index candles. A new strategy works in the backtest by itself.
- The option is the strike nearest to the index at the entry, priced with Dhan's one-minute expired option data. Inside a minute, its price is taken at the same point of its high-low range as the index in its own range.
- If stop loss and another level are touched in the same minute, the stop loss counts. Slippage is not included.
- Today's lot size and today's charges (`charges.ts`, rates of April 2026) are used for every date. Check the rates after each budget.
- A trade without a price at Dhan is listed as "No data" and is in no total.
- Index candles come from Upstox when `UPSTOX_ANALYTICS_TOKEN` is set (from January 2022), else from the user's broker. Option prices always come from the user's broker. A user without a connected broker, or with one that gives no old option prices, gets the result in index points, plus an estimated P&L in rupees for the chosen lots after charges. The option prices for it are calculated (`premium.ts`, Black-Scholes) from the index, India VIX and the days left to the nearest expiry. On at-the-money options of November and December 2026 they were usually within 10 to 15 percent of the real prices. The result of a trade is less certain than one price: for 22 BANKNIFTY trades of November and December 2026 the real premiums lost 857 points and the calculated ones 464. Expiry days could not be checked. Expiry weekdays are in the same file: change them when an exchange does. The lot size is read from Dhan's public instrument file. In both cases the report also shows about what the option costs at the stop and the targets.
- Upstox allows 2,000 requests in 30 minutes for the token, shared with the India candlestick page. One year needs about 28 (index and India VIX). Before customers use it, check with Upstox that results for other people may be made with this token.
- Limits: 1 year for each run, 5 years back. The last 20 runs of a user are kept.
- Speed: in points a few seconds. In rupees one Dhan request a second, so live trading keeps the rest of Dhan's limit. One day with trades needs one to a few requests.

Still to be checked with a real Dhan login: that BANKNIFTY and SENSEX history exists, and that `expiryCode` 1 with `WEEK` is the nearest expiry also in the week of a monthly expiry.

## India Index Strategies (Telegram alerts)

Page `/indian/strategies` (web; the India Index Strategies screen in the app). Telegram alerts of the same strategies, alert-only: no order, no broker account, independent of auto trade. Code: `src/india/alerts/`.

- A user adds one row per strategy + index + timeframe, with an SL buffer. Messages go to the row's chat ID, else to the user's default chat ID (`alert_channels`). Sent with the server bot (`TELEGRAM_BOT_TOKEN`) as HTML cards (`alert-messages.ts`), each with the disclaimer.
- Paid group: the signal card (index levels) when the setup is found; when the index reaches the entry, a `✅ ACTIVE` reply to it with the option's premiums (entry, TP1, TP2, SL); TP1, exit and cancel messages also reply to the card (`paidMessageId`).
- Free group (`alert_channels.freeChatId`, optional, with `premiumLink`): only the entry, without SL or targets, once the option's premium is ₹5 (`FREE_STEP`) above the entry; then a `₹125 ++` reply for every ₹5 (each one, also after a jump) until the target premium, and a `🎯 TARGET DONE` reply (also when the index reaches the target). Nothing on a stop loss. Each alert row can switch it off (`sendFree`). The daily report goes there too, with every alert of the day.
- Daily report (PNG): after 3:16 PM once every alert of the day is closed, at the latest 3:31 PM (an alert stuck without a price shows as Open). It goes to each group the day's alerts went to, with that group's alerts only, or to the default group when none carries a group, and to the free group with every alert of the day. When Telegram refuses it everywhere it is tried again every 30 s until 4:30 PM; `reportError` says why it did not go.
- Report columns, all for 1 lot: entry, exit, result, option points and P&L, then HIGH and HIGH P&L: the best option price from the entry to the exit (`alert_signals.premiumHigh`, read every few seconds with the index, so a spike between two reads can be missed) and what selling there would have made; the tile adds them up. Alerts from before `premiumHigh` was kept show a dash.
- Telegram command: `/report`, `/report_yesterday` or `/report 2026-12-21` in an India alerts group (default group, free group, an alert row's group or a group alerts went to) sends that group's report; `/india_report` does the same in any chat, also one linked to forex auto trade, where `/report` stays the forex report. Once a minute per chat.
- The India worker runs it (`AlertEngineService`, each second next to the paper-trade engine): candles and index prices from the server's Upstox token (`UPSTOX_ANALYTICS_TOKEN`), setups from `strategy/` and entry, TP1 and exit from `engine/rules.ts`, so an alert matches a paper trade and a backtest. The ATM option in the entry message comes from Dhan's public instrument file.
- Messages: setup, entry (with the ATM option), TP1, exit (with index points; with TP1 half counts at TP1), and a setup that ends without entry (stop or target first, not reached today, switched off). A restart cannot send one twice (unique setting + candle).
- Plan: the paid feature `india_candlestick` (no trial). The page itself needs only a login, not `INDIA_ACCESS`. Without the plan a row cannot be added or switched on, and the worker sends nothing for it (shown on the row).
- It replaces the India candlestick scanner: `IndiaCandlestickScheduler` no longer runs (set `INDIA_CANDLESTICK_LEGACY_SCAN=true` to run it again). Its old configs are not moved; users add their alerts again on the new page.
- Collections: `alert_channels`, `alert_settings`, `alert_signals`.

## Strategy results (dashboard and website)

Code: `src/strategy-performance/`. Backtest results of every strategy, best first.

- India: once a day the API (role `signal-worker`) queues one POINTS backtest of every strategy on every index over the last year (2 lots, default SL buffer, 15m or the strategy's own timeframe), owner `system:strategy-performance`. The India worker runs it like a customer's backtest, from the server's Upstox token. A failed run (for example stopped by a restart) is queued again the same day, at most 3 runs a day. The last 3 runs are kept.
- Forex: once a day, the 6 candlestick strategies on XAUUSD, EURUSD, GBPUSD and USDJPY, on one year of hourly candles from the owner's (super_admin) connected MT5 account, a paper account first. Pips, before spread and commission. Collection `strategy_performance`, document `FOREX`.
- Gold strategies: once a day, every backtest strategy in the Strategies list (not candlestick) on XAUUSD over the last 3 months, each on its own timeframe and default exit, through the same backtest as the Backtest page, on the owner's MT5 account (paper first, then the next account). A result made from public candles is dropped; a strategy that fails or takes more than 5 minutes is left out and named in `error`. Document `FOREX_ENGINE`. `PDH_PDL_BREAKOUT_FVG` (demo, not approved) and `SMC_GOLD_CHALLENGE` (lot size changes each day) are shown on the dashboard only.
- Without a connected owner MT5 account the forex and gold results are not rebuilt: the last stored ones stay, and the API logs `Forex performance:` / `Forex strategy performance:` warnings.
- When a calculation changes, raise `FOREX_VERSION` or `ENGINE_VERSION` so the stored results are rebuilt at once.
- `GET /strategy-performance` (login): India, forex and gold, for the dashboard. `GET /strategy-performance/public`: forex and gold (without the dashboard-only ones), for the website. India results stay behind the login until the advertising rules for Indian market strategy results are checked.

## Live trading

Each strategy runs in `PAPER` (default) or `LIVE` mode. Live sends real orders to the broker (Dhan only for now).

- No chasing (`INDIA_ENTRY_CHASE_LIMIT`, default `0.5`): a breakout (STOP) entry is not bought while the index is already past that share of the way from the entry to the target. The setup keeps waiting and is bought when the index comes back between the entry and that line (in a backtest, at the line). The stop loss before the entry, the target (MISSED) and 3:15 still cancel it. Limit entries are not affected. It is in `engine/rules.ts`, so paper and live trading, alerts and backtests all follow it. To remove it, set `INDIA_ENTRY_CHASE_LIMIT=off` (or `0`) in the API and worker `.env` and restart both; another share such as `0.3` moves the line.
- `INDIA_LIVE` in the API `.env`: `off` (default), `owner` (only the owner account) or `all` (every customer with the plan; check the SEBI retail algo rules first).
- Dhan accepts order place, modify and cancel only from a static IP whitelisted in the Dhan account (it can be changed once in 7 days). The India worker must run on that server.
- A strategy goes live from the India page with a confirmation (`PATCH /india/deployments/:id {mode:'LIVE', confirmLive:true}`). Its lots must be within the account's live max lots.
- Safety limits per account (`PATCH /india/account/live`): max lots a trade (default 2) and daily loss (default ₹5,000). At the daily loss limit open live trades are sold and no new live trade is bought that day.
- Entry: a LIMIT buy about 2% above the last price, cancelled when not filled in 15 seconds.
- Stop at the broker: once bought, a stop-loss order is kept at Dhan as a safety net (trigger one strategy-risk below the entry, about 2× the expected loss). The app still exits at its own stop.
- Exit: the stop order is cancelled, then a LIMIT sell about 3% below the last price, re-priced every 8 seconds. Never more than the broker holds is sold.
- Each order carries a tag (`correlationId`) of the trade id, so a lost reply is found again. A position closed in the Dhan app closes the trade as `NO_POSITION`.
- Code: `src/india/engine/live-orders.service.ts`, `src/india/broker/dhan/dhan.adapter.ts`. Dhan's order field names were taken from its docs and are read in more than one spelling: check them with one lot first.

## Plans

- Feature key `india_auto_trade`. It is sold separately: no forex plan and no free trial includes it, and it is checked even when `PLAN_FEATURE_ACCESS` is off.
- Two catalog rows are added **hidden** at start, with price 0: `india` (plan, 0 MT5 accounts) and `india_addon` (add-on for customers with a paid plan). To sell them, set a price and make them active in the owner console.
- A customer has one plan at a time, so a forex customer should buy the add-on: buying the India plan replaces the forex plan.
- Users without the feature who never used India auto trade see a preview page (web and app): how it works, the strategies with a short description (`summary` in each strategy), the India plan and add-on with their prices (overview `offer`, only when active and priced; the add-on is recommended to customers with a running paid plan), and the backtest.
- The backtest is free: it needs no plan, only access to the India page.
- Without the feature a strategy cannot be started. When the plan ends, the worker opens nothing new and cancels waiting setups within about a minute. Open trades are still managed to their stop, target or 15:15.
- The super admin always has access. Another admin needs the plan or an add-on granted in the owner console.

## Set up

1. In `.env` set `INDIA_ENCRYPTION_KEY` (see `.env.example`). Without it the forex API works as before, India login is refused and the worker does not start.
2. Local: `npm run dev:all` runs the API and the worker together and restarts both when code changes (`npm run start:dev` runs only the API). Server: `bash deploy.sh` in `release-api/` starts both.
3. Keep `INDIA_ACCESS=admin` until it is opened to customers, then set `all` and restart the API. The menu link appears for customers on the web and in the app at that point, with a lock when their plan does not include India.

Tests: `npm test -- src/india/`.

## Brokers (owner console)

Dhan, Zerodha and Angel One are built in. The owner turns each on or off and enters its keys in the web owner console, **Owner console → India brokers** (`GET/PUT /india/admin/brokers`, super admin only). Nothing in `.env` and no restart is needed.

- Keys are stored encrypted with `INDIA_ENCRYPTION_KEY` in the `broker_settings` collection (India database). Secrets are never sent back to the browser. If the encryption key changes, the keys must be entered again.
- The API and the India worker read the settings from memory and reload them every 30 seconds.
- Before the owner saves a broker: Dhan is on and others are off. Dhan's keys fall back to `DHAN_*` in `.env`.
- A broker the owner turns off takes no new logins. A customer already connected to it keeps working until they disconnect.
- Every broker sends the browser back to `<web address>/india-auto-trade`: register that redirect URL in each broker's app. The page passes on only the known login fields (`tokenId`, `request_token`, `auth_token`, `refresh_token`, `feed_token`); a login started in the mobile app is handed back to it.
- Zerodha and Angel One take only their login page (no pasted token). Their live index and option prices come from the server's Upstox token, so `UPSTOX_ANALYTICS_TOKEN` must be set. The exchange's option ids are the same at all three brokers and at Upstox.

| Broker | Owner enters | Login | Token ends | Live orders |
|---|---|---|---|---|
| Dhan | API key + secret, or partner ID + secret (optional) | Dhan's page (client ID first with a personal key), or a pasted token | 24 hours, renewed by the worker | Yes |
| Zerodha | Kite Connect API key + secret | Kite's page; `request_token` is exchanged with the secret | 6 AM IST next day | Yes (`MIS`, LIMIT / SL) |
| Angel One | SmartAPI API key, server static IP (optional) | Angel One's publisher login; the token comes back in the address | From the token (JWT) | Yes (`INTRADAY`, LIMIT / STOPLOSS_LIMIT) |

- Instrument files are loaded once a day: Kite `https://api.kite.trade/instruments/NFO` and `/BFO` (public CSV), Angel One `OpenAPIScripMaster.json` (~40 MB, read as it arrives).
- Order tags are at most 20 letters and digits (last 16 hex digits of the trade id, a role letter, a count), as Zerodha and Angel One allow.
- Zerodha and Angel One order fields were taken from their documentation and SDK and have not been tried with a real order yet: test each broker with one lot first.
- Every broker accepts orders only from a static IP registered in the customer's or owner's app at that broker.

### Add a broker

Implement `BrokerAdapter` (`src/india/broker/broker.types.ts`) with its `settingsFields` and `setupSteps`, then register it in `src/india/broker/broker.registry.ts` and as a provider in `src/india/india-core.module.ts`. A broker without its own prices can extend `UpstoxPriced` (`broker/upstox-priced.ts`) and load contracts with `DailyContracts`. `indexHistory` and `optionHistory` are optional: without them the broker has no backtest. The engine, strategies and pages need no change; the broker then appears in the owner console.

## Add a strategy

Implement `Strategy` (`src/india/strategy/strategy.types.ts`) and add it to `src/india/strategy/strategy.registry.ts`. It appears on the web page and in the app by itself. Optional settings there: allowed timeframes, even lots, suggested SL buffer, one trade at a time.

## Dhan

- Needs a client id and an access token (valid 24 hours). The paid Data API plan is needed only when `UPSTOX_ANALYTICS_TOKEN` is not set.
- With `UPSTOX_ANALYTICS_TOKEN` (free, read-only, valid 1 year) live index prices, option prices and candles come from Upstox (`backtest/upstox-index.ts`) for every account. Paper trading then goes on after the Dhan login has ended, and no login reminders are sent. Live candles are built from one-minute candles like in a backtest. All accounts share one price request every 2 seconds at most, about 900 of the 2,000 Upstox allows in 30 minutes. When the token ends or Upstox is down, nobody's trades are checked. Upstox says the token must not be shared with anyone; ask Upstox before customers trade on its prices.
- Upstox publishes a day's candles some hours after it ended. When the previous trading day is still missing in the session, no new trade is looked for until it arrives, and the India page says so.
- Dhan's option ids are the exchange's, so the same contract has the same id at Upstox.
- Old option prices still need the Data API plan. Connecting checks for it; without it a backtest uses calculated prices.
- The worker renews a token that is still valid, starting 6 hours before it expires. After it has expired, the user must connect again. Dhan documents renewal only for tokens created in Dhan Web, so after "Login with Dhan" expect to log in once a day.
- When live prices come from the Dhan login, the user gets a notification (phone push and the in-app list) up to 2 hours before the login ends when it was not renewed, and one after it has ended. They are sent by the API on weekdays from 08:00 to 15:30 IST, and only while a strategy is running or a trade is open. A login that Dhan ends early (a newer token was created) is shown only on the India page.
- Dhan keeps one token active at a time: creating or logging in to a new one ends the old one.

### Login with Dhan

The user logs in on Dhan's own page with mobile number and OTP or PIN; this app never sees them. Set one pair of keys in `.env` and restart the API:

| Keys | Who can log in |
|---|---|
| `DHAN_API_KEY`, `DHAN_API_SECRET` | Only the Dhan account that created the key (Dhan Web, Profile, Trading & Data APIs, API key). Valid 12 months. |
| `DHAN_PARTNER_ID`, `DHAN_PARTNER_SECRET` | Every Dhan customer. Dhan gives these after approving the partner application. |

Register this redirect URL at Dhan: `<web address>/india-auto-trade`. The address must be the one the user has open and is logged in on. From the mobile app the phone must be able to open it too, so `localhost` works only for the web page on the same computer.

### Sandbox

`https://sandbox.dhan.co/v2` has order endpoints and candles but no live prices (`/marketfeed/ltp`), and needs its own client id and token. It cannot run paper trading. It is meant for testing order placement, when live orders are built.
