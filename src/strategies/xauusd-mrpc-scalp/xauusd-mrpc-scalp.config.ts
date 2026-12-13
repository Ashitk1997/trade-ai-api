import { ConfigService } from '@nestjs/config';

export interface XauusdMrpcScalpEnvConfig {
  symbol: string;
  minConfidence: number;
  minRiskReward: number;
  maxSpread: number;
  newsFilterEnabled: boolean;
  atrVolatilityCap: number;
  mrpcTimeoutMs: number;
  reconnectIntervalMs: number;
}

export function readXauusdMrpcScalpConfig(config?: ConfigService): XauusdMrpcScalpEnvConfig {
  const env = process.env;
  const get = (key: string, fallback: string) => {
    if (config) {
      const v = config.get<string>(key);
      if (v !== undefined && v !== '') return v;
    }
    const raw = env[key];
    return raw !== undefined && raw !== '' ? String(raw) : fallback;
  };
  const num = (key: string, fallback: number) => {
    const parsed = Number(get(key, String(fallback)));
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const bool = (key: string, fallback: boolean) => {
    const raw = get(key, fallback ? 'true' : 'false').toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes';
  };
  return {
    symbol: get('XAUUSD_SYMBOL', 'XAUUSD').trim().toUpperCase(),
    minConfidence: num('SCALPING_MIN_CONFIDENCE', 70),
    minRiskReward: num('SCALPING_MIN_RR', 2),
    maxSpread: num('SCALPING_MAX_SPREAD', 0.85),
    newsFilterEnabled: bool('SCALPING_NEWS_FILTER_ENABLED', true),
    atrVolatilityCap: num('SCALPING_ATR_VOL_CAP', 3.5),
    mrpcTimeoutMs: num('MRPC_TIMEOUT', 25_000),
    reconnectIntervalMs: num('MRPC_RECONNECT_INTERVAL', 5_000),
  };
}