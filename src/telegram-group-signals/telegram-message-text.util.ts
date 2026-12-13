/** GramJS message body: plain text or media caption. */
export function telegramMessageText(message: {
  text?: string;
  message?: string;
}): string {
  if (typeof message.text === 'string' && message.text.trim()) {
    return message.text.trim();
  }
  if (typeof message.message === 'string' && message.message.trim()) {
    return message.message.trim();
  }
  return '';
}