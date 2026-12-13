# 72-hour soak test (demo accounts only)

Goal: before turning a new flag on in production, run the build for 72 hours on demo data with the flags you plan to use, and prove that it stays up, does not leak memory, and leaves no order in an unknown state.

**Rules**
- Demo MT5 accounts and a staging database only. The monitor refuses a database name containing `prod` unless `--allow-prod` is given.
- No real-money account may be linked to the staging database during the run.
- The monitor is read-only: it never writes to MongoDB, never calls a broker, never sends an order.

## 1. Prepare

1. A staging server, or the production server with a second PM2 app on another port, pointed at a separate database (for example `tradeai_staging`).
2. Build and deploy the release as described in `deployment.md`.
3. In the staging `.env`, turn on the flags under test, for example:
   ```
   TERMINAL_MANAGER_ENABLED=true
   TELEGRAM_ORDER_INTENTS=true
   TELEGRAM_EDIT_TRACKING=true
   TRADING_AUDIT_LOG=true
   ```
   For the PM2 split, use `ecosystem.split.example.cjs` (two processes) instead of `ecosystem.config.cjs`.
4. Link 2–3 **demo** MT5 accounts and one Telegram test group that posts signals. Turn on auto-trade for them during market hours.

## 2. Run the monitor

From the API folder on the server, in a `screen`/`tmux` session or as its own PM2 app:

```bash
MONGODB_URI=mongodb://127.0.0.1:27017/tradeai_staging \
HEALTH_URLS=http://127.0.0.1:4000/health,http://127.0.0.1:4001/health \
node scripts/soak-monitor.cjs --hours 72 --interval-min 5 --out soak-report.jsonl
```

Use one URL per process (one URL for the single-process setup). Each sample appends one JSON line to the report and prints alerts as they happen.

| Check | Alert when |
|---|---|
| `/health` of each process | not reachable or not `ok` |
| Restarts | uptime goes backwards (PM2 restart or crash) |
| Memory | RSS grows more than 300 MB above the first sample |
| Terminals | any `terminalSessions` in status `error` |
| Terminal manager | `/health` reports a `lastPassError` |
| Order intents | any created during the run end `unknown`, `not_found` or `unresolved`; any stay `sending` for more than 15 minutes (reconciler not running) |
| Trading audit | more than 20 `error` outcomes in the last hour |
| Telegram signals | more than 10 failed signals in the last hour |

## 3. During the run

- Restart once on purpose (`pm2 restart trade-ai-api`) about 24 hours in. Expect exactly one restart alert. Afterwards terminals must come back without a duplicate order, and pending intents must be reconciled.
- Check `pm2 logs` daily for repeated errors.
- If an alert shows an order intent needing a check, open `GET /api/v1/signals/order-intents` and compare it with the demo terminal's history.

## 4. Result

```bash
node scripts/soak-monitor.cjs --summarize soak-report.jsonl --min-hours 72
```

The summary prints, per process, the down samples, restarts and RSS growth, plus the final counts and every alert. `RESULT: PASS` (exit code 0) needs at least 72 hours of samples and no alerts. Explain any alert you accept in the release notes, such as the planned restart.

Keep `soak-report.jsonl` with the release. A flag may go to production only after a passing run, or a run whose alerts have each been explained.

## Status

The monitor was tested on a throwaway database for a short run. It reported a stopped process as unhealthy, counted a seeded terminal in `error`, and refused a `prod` database name. **No 72-hour run has been done yet.** It needs a staging server with demo accounts.
