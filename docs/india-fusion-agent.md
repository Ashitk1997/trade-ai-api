# India Fusion AI agent

Phase 1: the agent sends Telegram alerts and shows a dashboard. It never places orders. Only platform staff (admin, super_admin) can use it while it is being tested.

## What it does

The India worker scans NIFTY, BANKNIFTY and SENSEX once per finished 5-minute candle, 20 seconds after the candle closes. It scans only in market hours (09:15–15:30 IST), and only while at least one staff member has alerts switched on.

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

Alerts go to the chat set on the Fusion page. If no chat is set there, they go to the staff member's India alerts chat. Alerts never show lots.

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

## API (staff only)

- `GET /india/fusion` returns the settings, the newest scan of each index, today's score line, the last 30 alerts and `paper` (open trades, recent trades, stats).
- `PUT /india/fusion/settings` takes `{ enabled, underlyings, telegramChatId, aiExplain, alertUntil }`. `alertUntil` is one of `13:00`, `15:15`, `15:30`.
- `POST /india/fusion/refresh` scores every index now. The result is saved as a MANUAL scan and is never sent to Telegram.

Data is stored in the India database:

- `india_fusion_settings`: one row per owner.
- `india_fusion_snapshots`: one row per scan, kept 30 days.

Code: `src/india/fusion/`. The pure scores are in `fusion-scores.ts`. The scan, plan and alerts are in `fusion.service.ts`.

## Next phases

- Live trading only after the owner approves.
- Opening the agent to customers needs a paid India plan or add-on; it is never free.
