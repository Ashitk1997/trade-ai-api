import { buildPushVoiceSpeech } from '../notifications/push-voice-alert.script';
import { newsTextForPush } from '../news/news-push-voice.util';

/** Plain text from Telegram HTML for Edge TTS. */
export function telegramAlertHtmlToPlain(htmlOrText: string): string {
  return newsTextForPush(htmlOrText);
}

export function telegramAlertVoiceSpeech(htmlOrText: string): string {
  const plain = telegramAlertHtmlToPlain(htmlOrText);
  if (!plain) return '';
  const bits = plain.split(' · ').filter(Boolean);
  const title = bits[0]?.slice(0, 100) ?? plain.slice(0, 100);
  const body = (bits.slice(1).join(' · ') || plain).slice(0, 380);
  return buildPushVoiceSpeech(title, body);
}