import { StrategyId } from '../strategies/strategy.types';
import { AutoTradeSignal } from './auto-trade.schema';
import type { TelegramAlertTodaySummary } from './telegram-daily-report.util';

/** Extra Telegram alert lane (does not replace primary MT5+Telegram). */
export type TelegramWatchEntry = {
  strategyId: StrategyId;
  timeframe?: number;
  strategyParams?: Record<string, number>;
  /** When false, the watch stays listed but sends no Telegram alerts until re-enabled. */
  alertsEnabled?: boolean;
  lastSignal?: AutoTradeSignal;
  lastSignalAt?: Date;
  /** Telegram entry signals sent today (IST); set in API responses only. */
  alertsSentToday?: number;
  /** Today’s sent alerts for this add-on (IST); API responses only. */
  alertsToday?: TelegramAlertTodaySummary[];
  /** Last closed entry bar (H1/H4) scanned for Telegram add-on alerts. */
  lastTelegramBarScanTime?: number;
};
