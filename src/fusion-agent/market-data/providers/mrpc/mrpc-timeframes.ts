/** MQL5 ENUM_TIMEFRAMES values for MetaRPC /PriceHistory */
export const MRPC_PERIOD: Record<string, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 16385,
  '4h': 16388,
  '1d': 16408,
};

export function toMrpcPeriod(timeframe: string): number {
  const tf = timeframe.trim().toLowerCase();
  const p = MRPC_PERIOD[tf];
  if (p == null) {
    throw new Error(`Unsupported timeframe for MRPC: ${timeframe}`);
  }
  return p;
}