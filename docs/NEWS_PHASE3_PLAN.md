# Economic News — Phase 3

1. **Historical snapshots** — point-in-time forecast/actual + XAU 5/15/30m + MFE/MAE for backtest prep.
2. **Spread gate** — MT5 tick spread check on automated XAU orders (`maxSpreadPrice` per user).
3. **Per-user Telegram** — owner `telegramChatId` from auto-trade sessions, else `TELEGRAM_CHAT_ID`.
4. **Mobile** — `/(menu)/economic-news` risk status + today calendar.
5. **APIs** — `GET /news/snapshots`, `GET /news/snapshots/:eventId`.