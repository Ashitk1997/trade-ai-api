import type { NotificationKind, NotificationSource } from './notification.types';

/** Logical profile — maps to Android res/raw + notification channel. */
export type PushSoundProfile = 'default' | 'error' | 'warn' | 'success' | 'trade';

/** Android: filename in res/raw (no extension). iOS/web: file basename with extension. */
export const PUSH_SOUND_FILES: Record<PushSoundProfile, { android: string; file: string }> = {
  default: { android: 'notif_default', file: 'notif_default.wav' },
  error: { android: 'notif_error', file: 'notif_error.wav' },
  warn: { android: 'notif_warn', file: 'notif_warn.wav' },
  success: { android: 'notif_success', file: 'notif_success.wav' },
  trade: { android: 'notif_trade', file: 'notif_trade.wav' },
};

export const PUSH_CHANNEL_IDS: Record<PushSoundProfile, string> = {
  default: 'tradeai_default',
  error: 'tradeai_error',
  warn: 'tradeai_warn',
  success: 'tradeai_success',
  trade: 'tradeai_trade',
};

export function pushSoundProfile(
  kind: NotificationKind,
  source?: NotificationSource,
): PushSoundProfile {
  if (kind === 'error') return 'error';
  if (kind === 'warn') return 'warn';
  if (source === 'telegram-signal') return 'trade';
  if (source === 'news') return kind === 'success' ? 'success' : 'warn';
  if (kind === 'success') return 'success';
  return 'default';
}