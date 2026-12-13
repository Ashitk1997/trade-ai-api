import { formatTgAutoTradeFailedTelegramMessage } from './telegram-tg-lifecycle-notify.util';

describe('formatTgAutoTradeFailedTelegramMessage', () => {
  it('includes symbol, direction, and broker error text', () => {
    const text = formatTgAutoTradeFailedTelegramMessage({
      symbol: 'xauusd',
      direction: 'BUY',
      error: 'TRADE_RETCODE_INVALID_PRICE · Invalid price',
      accountHint: '6b04088cbb2f49da0e92c0d2',
    });
    expect(text).toContain('TG auto-trade failed');
    expect(text).toContain('XAUUSD · BUY');
    expect(text).toContain('…92c0d2');
    expect(text).toContain('INVALID_PRICE');
  });

  it('labels Fusion failures', () => {
    const text = formatTgAutoTradeFailedTelegramMessage({
      symbol: 'BTCUSD',
      direction: 'SELL',
      error: 'No order placed',
      sourceLabel: 'Fusion MT5',
    });
    expect(text).toContain('Fusion MT5 auto-trade failed');
    expect(text).toContain('BTCUSD · SELL');
  });
});