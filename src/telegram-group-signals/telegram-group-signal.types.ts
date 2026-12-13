export type SignalDirection = 'BUY' | 'SELL';

export type SignalEntryType = 'FIXED' | 'ZONE' | 'MARKET';

export type TelegramSignalStatus =
  | 'RECEIVED'
  | 'REJECTED'
  | 'DUPLICATE'
  | 'NOTIFIED'
  | 'CANCELLED';

export type TelegramIngestKind = 'live' | 'history';

export type StandardizedTelegramSignal = {
  symbol: string;
  direction: SignalDirection;
  entry: {
    type: SignalEntryType;
    price: number | null;
    low: number | null;
    high: number | null;
  };
  targets: Array<{ target: number; price: number }>;
  stopLoss: number | null;
  source: {
    type: 'TELEGRAM';
    groupId: string;
    groupName: string;
    messageId: number;
    senderId: string;
    messageTimestamp: number;
    /** Telegram reply_to_msg_id when this is a threaded follow-up */
    replyToMessageId?: number;
  };
  status: TelegramSignalStatus;
  rawMessage: string;
  ingestKind: TelegramIngestKind;
  rejectReason?: string;
};