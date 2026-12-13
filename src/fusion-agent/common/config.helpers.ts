import { ConfigService } from '@nestjs/config';

export const SYNC_TIMEFRAMES = ['5m', '15m', '30m', '1h', '4h'] as const;
export type SyncTimeframe = (typeof SYNC_TIMEFRAMES)[number];

/** Default BUY/SELL alert evaluation timeframes (30m excluded unless configured). */
export const DEFAULT_ALERT_TIMEFRAMES = ['5m', '15m', '1h', '4h'] as const;

export function parseList(config: ConfigService, key: string, fallback: string[]): string[] {
  const raw = config.get<string>(key);
  if (!raw?.trim()) return fallback;
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

export function defaultSymbols(config: ConfigService): string[] {
  return parseList(config, 'FUSION_AGENT_SYMBOLS', parseList(config, 'DEFAULT_SYMBOLS', ['XAUUSD', 'BTCUSD']));
}

export function defaultTimeframes(config: ConfigService): string[] {
  const list = parseList(config, 'FUSION_AGENT_TIMEFRAMES', parseList(config, 'DEFAULT_TIMEFRAMES', [...SYNC_TIMEFRAMES]));
  return list.filter((tf): tf is SyncTimeframe => SYNC_TIMEFRAMES.includes(tf as SyncTimeframe));
}

export function defaultAlertTimeframes(config: ConfigService): string[] {
  const list = parseList(config, 'FUSION_AGENT_ALERT_TIMEFRAMES', [...DEFAULT_ALERT_TIMEFRAMES]);
  return list.filter((tf): tf is SyncTimeframe => SYNC_TIMEFRAMES.includes(tf as SyncTimeframe));
}