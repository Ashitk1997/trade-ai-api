# India auto trade

Auto trade for Indian index options (NIFTY, BANKNIFTY, SENSEX). **Paper trading only: the code has no way to send a real order.**

## Processes

| Process | Runs | URL |
|---|---|---|
| `trade-ai-api` (`dist/main.js`) | `/india/*` routes, login, billing, forex | the API URL |
| `trade-ai-india-worker` (`dist/india-worker.js`) | India trade engine | none |

They talk only through the database `INDIA_DB_NAME` (default `trade_ai_india`, on the same MongoDB server). The MongoDB user must be allowed to read and write it. Either process can be restarted without touching the other.

Run one worker. If a second one is started by mistake it stands by: only the holder of the `india:engine` lease trades. After a crash a new worker takes over within 15 seconds. The page shows a warning while no worker is running.

## How a trade works

1. When an index candle closes, each running strategy checks the index chart for a setup (entry, stop loss, target).
2. When the index reaches the entry, the at-the-money option of the nearest expiry is bought: CE for a buy setup, PE for a sell setup.
3. The option is sold when the index reaches the stop loss or target, when the user closes it, or at 15:15 IST.

Prices are checked about once a second (Dhan's quote limit). Paper fills use the option's last traded price, and P&L is before brokerage and taxes. Strike, expiry and lot size come from Dhan's daily instrument file. There is no limit on trades or on daily loss.

## Plans

- Feature key `india_auto_trade`. It is sold separately: no forex plan and no free trial includes it, and it is checked even when `PLAN_FEATURE_ACCESS` is off.
- Two catalog rows are added **hidden** at start, with price 0: `india` (plan, 0 MT5 accounts) and `india_addon` (add-on for customers with a paid plan). To sell them, set a price and make them active in the owner console.
- A customer has one plan at a time, so a forex customer should buy the add-on: buying the India plan replaces the forex plan.
- Without the feature a strategy cannot be started. When the plan ends, the worker opens nothing new and cancels waiting setups within about a minute. Open trades are still managed to their stop, target or 15:15.
- The super admin always has access. Another admin needs the plan or an add-on granted in the owner console.

## Set up

1. In `.env` set `INDIA_ENCRYPTION_KEY` (see `.env.example`). Without it the forex API works as before, India login is refused and the worker does not start.
2. Local: `npm run dev:all` runs the API and the worker together and restarts both when code changes (`npm run start:dev` runs only the API). Server: `bash deploy.sh` in `release-api/` starts both.
3. Keep `INDIA_ACCESS=admin` until it is opened to customers, then set `all` and restart the API.

Tests: `npm test -- src/india/`.

## Add a broker

Implement `BrokerAdapter` (`src/india/broker/broker.types.ts`), then register it in `src/india/broker/broker.registry.ts` and as a provider in `src/india/india-core.module.ts`. The engine, strategies and pages need no change if the broker logs in with a client id and access token.

## Add a strategy

Implement `Strategy` (`src/india/strategy/strategy.types.ts`) and add it to `src/india/strategy/strategy.registry.ts`. It appears on the web page and in the app by itself.

## Dhan

- Needs a client id, an access token (valid 24 hours) and the paid Data API plan.
- The worker renews a token that is still valid, starting 6 hours before it expires. After it has expired, the user must paste a new one.
