# India Fusion AI agent

Phase 1: the agent sends Telegram alerts and shows a dashboard. It never places orders. Platform staff (admin, super_admin) can always use it. Customers can use it when India is open to them (`INDIA_ACCESS=all`) and their paid plan or add-on includes the `india_fusion` feature (see Plan below).

## What it does

The India worker scans NIFTY, BANKNIFTY and SENSEX once per finished 5-minute candle, 20 seconds after the candle closes. It scans only in market hours (09:15–15:30 IST), and only while at least one allowed user has alerts switched on.

Each index gets a score from −100 to +100. The score combines three parts:

| Part | Weight | Source |
|---|---|---|
| Technical | 60% | Upstox index candles (5m, 15m, 1h), built the same way as the backtests: 1h trend, 15m EMA 20/50, 5m EMA 9/21, 5m RSI, opening range (first 15 min), today's average price, previous day high/low |
| Options | 25% | Upstox option chain of the nearest expiry: PCR of open interest, open-interest build-up near the money since yesterday, put wall vs call wall |
| News | 15% | Free Indian market RSS feeds (ET Markets, Business Standard, Mint, BusinessLine), last 8 hours, market-wide headlines only (BANKNIFTY also counts bank news), keyword tone |

If the option chain or the news cannot be read, that part is left out and the remaining weights are scaled up to 100%. Global cues (GIFT Nifty, US markets, crude) are not used because there is no free source for them.

The agent decides BUY CE when the score is at least +35 and the technical part is at least +25. It decides BUY PE at −35 and −25. Anything else is WAIT. On expiry day the score threshold rises to ±45.

For a BUY decision the agent also gives a trade plan:

- **Stop loss:** 1.5 × the ATR of the 5-minute candles, clamped to an index range. NIFTY 15–60 points, BANKNIFTY 40–150 points, SENSEX 50–200 points.
- **Targets:** TP1 at 1:1, TP2 at 1:2.
- **Option:** the ATM option of the nearest expiry, priced from its live chain price. The SL, TP1 and TP2 premiums are estimated with the same Black-Scholes code as India alerts.

## Alerts

A scan sends an alert only when all of these are true:

- The decision is BUY CE or BUY PE, and the previous scan of that index decided something else.
- The time is between 09:30 and the owner's "Alerts until" setting: 1:00 PM, 3:15 PM (square-off, the default) or 3:30 PM (market close). This applies on expiry day too. In the 6-month backtest, NIFTY + SENSEX alerts before 1:00 PM made +0.23 R per trade, and later alerts lost a little (−0.03 R).
- The last alert for that index was at least 15 minutes ago.

Only NIFTY and SENSEX are alerted by default. BANKNIFTY lost money in the backtest, so it is off by default. It is still scored on the dashboard and can be switched on.

Alerts go to the chat set on the Fusion page. If no chat is set there, they go to the user's India alerts chat. Alerts never show lots.

When `LLM_API_KEY` is set and "AI explanation" is on, each alert gets a short explanation from the LLM. The LLM is called only for alerts, never on every scan, because each call costs API usage.

## Paper trades (phase 2)

Every alert is paper-traded. No order is placed.

- **Entry:** the alert's ATM option at its real price from Upstox at that moment. The P&L is for 1 lot of the option's current lot size. Lots never appear in Telegram.
- **One trade per index:** while a trade is open, a new call on the same side is not sent. A call on the opposite side first closes the open trade (exit reason REVERSED), then alerts and opens the new one.
- **Exits:** the worker checks the index and option prices every 5 seconds. It uses the backtest's rules on index levels:
  - stop loss first, then TP2 (1:2);
  - TP1 (1:1) only sends a reply and the stop stays;
  - 15:15 closes whatever is still open;
  - a trade left open from an earlier day closes at its last price.
  - The exit premium is the option's last price.
- **Alerts until:** after the "Alerts until" time no new trade opens, but open trades run to 15:15.
- **Telegram:** TP1 and the exit are sent as replies to the alert. The exit reply shows option points, HIGH and the P&L net of estimated charges. After 15:30 each owner gets a summary of that day's trades for their indices, once, and only on days with trades.
- **Dashboard:** open trades with their result so far, the last 50 closed trades, and totals for today, the last 30 days and all time.

Data: `india_fusion_trades`. The rules are in `fusion-trades.ts`.

## Plan

- Feature key `india_fusion` ("India Fusion AI agent"), separate from the forex `fusion_agent`.
- It comes with the India Auto-Trade plan and the India Auto-Trade add-on. Rows stored before the feature existed get it once on API start (`seededFeatures` marks this, so an owner who removes it keeps it removed). The owner can also tick it on any plan in the plan editor.
- It is sold separately like `india_auto_trade`: an old plan without a feature list does not get it, and a free trial never does (`paidFeatures`).
- Staff never need a plan. For customers the worker reads the plan again every 5 minutes; alerts and the daily report stop when the plan ends.
- Paper trades are the agent's, not a customer's: one per index, the same on every dashboard. Each user's alerts go to their own Telegram chat.
- Without the feature the web page and the app screen show "Not in your plan" with a link to the plans.

## Backtest

The live rules replayed on past one-minute index candles from Upstox, every 5 minutes (`fusion-backtest.ts`):

- a new BUY CE / BUY PE from 09:30 until the chosen alert end, at most every 15 minutes per index, only when the previous scan's decision was different;
- one paper trade per index; a call on the open side is not taken, the opposite call closes the open trade as REVERSED first;
- each minute the stop loss counts before TP2, TP1 is marked, 15:15 closes everything;
- the ATM option's price is calculated from the index, India VIX and the days to expiry; today's lot size and charges; P&L of 1 lot after charges.

Only the technical part (60% of the live score) can be backtested: past option chains and news are not available, so live calls can differ.

A backtest is queued (`india_fusion_backtests`, one running per user, the last 10 kept) and runs in the India backtest process (`node india-backtest.js <id> fusion`), started by the same dispatcher as strategy backtests. Dates: at most 1 year, from 1 January 2022, ending before today.

Reports: a PDF (summary page, then every trade grouped by day), a PNG of the summary, or a CSV of every trade (`backtest/backtest-file.ts`). Strategy backtests have the same three downloads (`backtest/backtest-export.ts`).

## Auto trade (strategy `FUSION_AI`)

India Fusion AI can be added as a strategy under Indian Market → Auto trade, like the other India strategies. It trades
through the user's connected broker with the normal India engine: paper by default, live only when `INDIA_LIVE` and the
plan allow it and the user switches the strategy to live.

- Needs the India plan or add-on with `india_fusion` (staff always). Without it the strategy is listed with a lock.
- 5-minute candles only. Settings: indices, lots and "entries till" `13:00` (default) or `15:15`. No SL buffer.
- Same rules as the Fusion backtest, so live matches it. Only the candle (technical) score is used, because the
  backtest has no past option chains or news. The alerts on this page also use the option chain and news, so an
  alert and an auto trade can differ.
- After each 5-minute candle: a setup when the decision turns to BUY CE / BUY PE from the previous candle's decision,
  from 09:30 to the entry end, at least 15 minutes after the last setup of the day.
- Bought at once (entry type `MARKET`, the no-chasing rule does not apply). SL 1.5 × ATR (index limits), target 1:2,
  where the whole quantity is sold. There is no half exit at 1:1.
- The opposite call closes the open trade (exit `REVERSED`) and buys the other side. 15:15 squares off.
- Not in India alerts or the strategy backtest; use the Fusion backtest on this page.

Code: `src/india/strategy/fusion-ai.ts`; the engine passes it a `StrategyContext` (open side, last setup, expiry day).
Tests: `fusion-ai.spec.ts` checks that it makes the same calls as `simulateFusion`.

## API

Staff, and users whose plan includes `india_fusion`. Others get 403 `PLAN_FEATURE_REQUIRED`.


- `GET /india/fusion` returns the settings, the newest scan of each index, today's score line, the last 30 alerts and `paper` (open trades, recent trades, stats).
- `PUT /india/fusion/settings` takes `{ enabled, underlyings, telegramChatId, aiExplain, alertUntil }`. `alertUntil` is one of `13:00`, `15:15`, `15:30`.
- `POST /india/fusion/refresh` scores every index now. The result is saved as a MANUAL scan and is never sent to Telegram.
- `GET|POST /india/fusion/backtests` lists or queues a backtest (`{ from, to, underlyings, alertUntil }`); `GET /india/fusion/backtests/:id` returns it with its trades; `DELETE` cancels or removes it.
- `GET /india/fusion/backtests/:id/export?format=pdf|png|csv` returns `{ filename, mimeType, data (base64), trades }`. The strategy backtest has the same: `GET /india/backtests/:id/export?format=…`.

Data is stored in the India database:

- `india_fusion_settings`: one row per owner.
- `india_fusion_snapshots`: one row per scan, kept 30 days.

Code: `src/india/fusion/`. The pure scores are in `fusion-scores.ts`. The scan, plan and alerts are in `fusion.service.ts`.

## Next phases

- Live trading only after the owner approves.
- The India plan and add-on stay hidden until the owner sets a price; the agent is never free.
