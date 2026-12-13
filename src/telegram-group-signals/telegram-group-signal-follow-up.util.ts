import { SignalDirection } from './telegram-group-signal.types';
import { stripMessageNoise } from './parse-telegram-group-signal.util';

/** Re-entry hints such as "BUY again same level" / "SELL again at same level". */
export function isSignalFollowUpMessage(text: string): boolean {
  const t = stripMessageNoise(text);
  if (!t || t.length < 6) return false;
  const lower = t.toLowerCase();
  const hasAgain = /\bagain\b/i.test(lower);
  const sameLevel = /\bsame\s+level\b/i.test(lower) || /\bat\s+(?:the\s+)?same\s+level\b/i.test(lower);
  const hasSide = /\b(?:buy|sell|long|short)\b/i.test(t);
  if (sameLevel && (hasAgain || hasSide)) return true;
  if (hasAgain && /\blevel\b/i.test(lower) && hasSide) return true;
  return false;
}

export function parseFollowUpDirection(text: string): SignalDirection | undefined {
  const t = stripMessageNoise(text);
  const hasBuy = /\b(?:BUY|LONG)\b/i.test(t);
  const hasSell = /\b(?:SELL|SHORT)\b/i.test(t);
  if (hasBuy && !hasSell) return 'BUY';
  if (hasSell && !hasBuy) return 'SELL';
  return undefined;
}