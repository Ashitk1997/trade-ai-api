export interface Candle {
  symbol: string;
  timeframe: string;
  time: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  provider: string;
  isClosed?: boolean;
}
