import { dedupeTelegramGroupListRows, telegramBotCanonicalChatId, telegramChatIdsMatch } from './telegram-chat-id.util';

describe('dedupeTelegramGroupListRows', () => {
  it('keeps distinct chats even when their titles match', () => {
    const groups = [
      { chatId: '-100111', title: 'Signals', enabled: true },
      { chatId: '-100222', title: 'Signals', enabled: false },
    ];
    expect(dedupeTelegramGroupListRows(groups)).toHaveLength(2);
  });
});

describe('telegramChatIdsMatch', () => {
  it('matches peer id aliases', () => {
    expect(telegramChatIdsMatch('-1001234567890', '1234567890')).toBe(true);
    expect(telegramChatIdsMatch('1234567890', '-1001234567890')).toBe(true);
  });

  it('rejects different chats', () => {
    expect(telegramChatIdsMatch('-100111', '-100222')).toBe(false);
  });
});

describe('telegramBotCanonicalChatId', () => {
  const def = '-1004402853932';

  it('uses server default when ids match aliases', () => {
    expect(telegramBotCanonicalChatId('4402853932', def)).toBe(def);
    expect(telegramBotCanonicalChatId('-4402853932', def)).toBe(def);
  });
});