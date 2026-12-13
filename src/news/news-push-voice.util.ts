import type { NewsNotificationType } from './news-notification.service';
import { joinVoiceAlertParts, voiceSpeakText } from '../notifications/push-voice-alert.script';

/** Strip Telegram HTML for FCM title/body. */
export function newsTextForPush(htmlOrText: string): string {
  return htmlOrText
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/?(b|i)>/gi, '')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/[^\S\n]+/g, ' ')
  .replace(/\n+/g, ' · ')
  .trim()
  .slice(0, 240);
}

/**
 * News, market-direction (gold bullish/bearish/mixed) and trading-block alerts are
 * spoken as plain text-to-speech of the actual title/body — no fixed script template,
 * unlike the strategy/Telegram-signal voice builders.
 */
export function newsPushVoiceFor(_type: NewsNotificationType, plainTitle: string, plainBody: string): string {
  return joinVoiceAlertParts([voiceSpeakText(plainTitle), voiceSpeakText(plainBody)]);
}