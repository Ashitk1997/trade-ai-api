export type NotificationKind = 'error' | 'warn' | 'info' | 'success';

export type NotificationSource =
  | 'auto-trade'
  | 'broker'
  | 'telegram-signal'
  | 'telegram-alert'
  | 'news'
  | 'fusion-agent';

export type NotificationItem = {
  id: string;
  kind: NotificationKind;
  source: NotificationSource;
  title: string;
  body: string;
  at: string;
  href?: string;
  read?: boolean;
};

export type NotificationFeedResponse = {
  items: NotificationItem[];
  unreadCount: number;
  fetchedAt: string;
};