import { formatTgTrailSlNotification } from './telegram-tg-lifecycle-notify.util';

/** Push + in-app copy when broker SL is trailed after a TG auto-trade. */
export function formatTgTrailSlPushNotification(input: {
  symbol: string;
  direction: 'BUY' | 'SELL';
  nextSl: number;
  prevSl: number;
  stepPoints: number;
  ticket?: number;
}): { title: string; body: string; voiceSpeech: string } {
  return formatTgTrailSlNotification({ symbol: input.symbol, slPrice: input.nextSl });
}