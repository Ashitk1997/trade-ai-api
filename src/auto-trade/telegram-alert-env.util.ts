import { ConfigService } from '@nestjs/config';
import { getStrategyDefinition } from '../strategies/strategy-catalog';
import { StrategyId } from '../strategies/strategy.types';

/** true / 1 / yes → show catalog strategy name on Telegram signal alerts (local testing). Default: off (live). */
export function telegramAlertShowStrategyName(config: ConfigService): boolean {
  const raw = (config.get<string>('TELEGRAM_ALERT_SHOW_STRATEGY') ?? '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes';
}

export function telegramAlertStrategyLabel(config: ConfigService, strategyId: StrategyId): string | undefined {
  if (!telegramAlertShowStrategyName(config)) return undefined;
  const definition = getStrategyDefinition(strategyId);
  if (definition?.name) return definition.name;
  return strategyId.replaceAll('_', ' ');
}

/** Telegram signal layout: rich premium card (default) or compact keycap legacy. */
export function telegramGoldAlertRich(config: ConfigService): boolean {
  const raw = (config.get<string>('TELEGRAM_GOLD_ALERT_STYLE') ?? 'rich').trim().toLowerCase();
  return raw !== 'compact' && raw !== 'false' && raw !== '0' && raw !== 'no';
}

/** Footer disclaimer on rich Gold alerts (default on). */
export function telegramAlertShowDisclaimer(config: ConfigService): boolean {
  const raw = (config.get<string>('TELEGRAM_ALERT_DISCLAIMER') ?? 'true').trim().toLowerCase();
  return raw !== 'false' && raw !== '0' && raw !== 'no';
}
