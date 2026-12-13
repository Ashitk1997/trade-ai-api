import { ConfigService } from '@nestjs/config';

export interface XauusdMrpcSwingEnvConfig {
  symbol: string;
  minConfidence: number;
  minRiskReward: number;
  maxSpread: number;
  newsFilterEnabled: boolean;
  atrVolatilityCap: number;
}

function readNum(config: ConfigService | undefined, key: string, fallback: number): number {
  const env = process.env;
  let raw: string | undefined;
  if (config) {
    const v = config.get<string>(key);
    if (v !== undefined && v !== '') raw = v;
  }
  if (raw === undefined) raw = env[key];
  const parsed = Number(raw ?? String(fallback));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readBool(config: ConfigService | undefined, key: string, fallback: boolean): boolean {
  const env = process.env;
  let raw: string | undefined;
  if (config) {
    const v = config.get<string>(key);
    if (v !== undefined && v !== '') raw = v;
  }
  if (raw === undefined) raw = env[key];
  const text = (raw ?? (fallback ? 'true' : 'false')).toLowerCase();
  return text === '1' || text === 'true' || text === 'yes';
}

export function readXauusdMrpcSwingConfig(config?: ConfigService): XauusdMrpcSwingEnvConfig {
  const fallbackSpread = readNum(config, 'SCALPING_MAX_SPREAD', 0.85);
  return {
    symbol: (config?.get<string>('XAUUSD_SYMBOL') ?? process.env.XAUUSD_SYMBOL ?? 'XAUUSD').trim().toUpperCase(),
    minConfidence: readNum(config, 'SWING_MIN_CONFIDENCE', readNum(config, 'SCALPING_MIN_CONFIDENCE', 55)),
    minRiskReward: readNum(config, 'SWING_MIN_RR', 2.5),
    maxSpread: readNum(config, 'SWING_MAX_SPREAD', Math.max(fallbackSpread, 1.2)),
    newsFilterEnabled: readBool(config, 'SWING_NEWS_FILTER_ENABLED', readBool(config, 'SCALPING_NEWS_FILTER_ENABLED', true)),
    atrVolatilityCap: readNum(config, 'SWING_ATR_VOL_CAP', 4.5),
  };
}