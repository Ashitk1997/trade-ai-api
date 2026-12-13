import type { StandardizedTelegramSignal } from './telegram-group-signal.types';

/** Max Telegram text kept on ingested signal rows (UI + export). */
export const TELEGRAM_RAW_MESSAGE_DB_MAX = 2_000;

export function trimTelegramRawMessageForDb(text: string): string {
  return text.trim().slice(0, TELEGRAM_RAW_MESSAGE_DB_MAX);
}

/** Payload persisted in Mongo — raw text lives only on `rawMessage` field (no duplicate). */
export type TelegramSignalPayloadDoc = Omit<StandardizedTelegramSignal, 'rawMessage'>;

export function telegramSignalPayloadForDb(signal: StandardizedTelegramSignal): TelegramSignalPayloadDoc {
  const { rawMessage: _omit, ...payload } = signal;
  return payload;
}

export function hydrateTelegramSignalPayload(
  payload: TelegramSignalPayloadDoc | StandardizedTelegramSignal,
  rawMessage?: string,
): StandardizedTelegramSignal {
  const row = payload as StandardizedTelegramSignal;
  if (row.rawMessage?.trim()) return row;
  return { ...payload, rawMessage: rawMessage?.trim() ?? '' };
}

/** Small document for non-trade group chatter (REJECTED). */
export function telegramRejectedPayloadForDb(input: {
  symbol: string;
  direction: 'BUY' | 'SELL';
  groupId: string;
  groupName: string;
  messageId: number;
  senderId: string;
  messageTimestamp: number;
  ingestKind: StandardizedTelegramSignal['ingestKind'];
}): TelegramSignalPayloadDoc {
  return {
    symbol: input.symbol,
    direction: input.direction,
    entry: { type: 'MARKET', price: null, low: null, high: null },
    targets: [],
    stopLoss: null,
    source: {
      type: 'TELEGRAM',
      groupId: input.groupId,
      groupName: input.groupName,
      messageId: input.messageId,
      senderId: input.senderId,
      messageTimestamp: input.messageTimestamp,
    },
    status: 'REJECTED',
    ingestKind: input.ingestKind,
  };
}