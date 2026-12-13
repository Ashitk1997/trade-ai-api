import {
  formatTelegramGoldScalpAlert,
  formatTelegramGoldTargetHitReply,
  formatTelegramSignalAlert,
} from './telegram-alert.format';

describe('formatTelegramSignalAlert', () => {
  it('matches compact hashtag + keycap layout', () => {
    const text = formatTelegramSignalAlert({
      strategyId: 'GOLD_SCALP',
      symbol: 'XAUUSD',
      side: 'SELL',
      entry: 4130,
      stopLoss: 4140,
      tp1: 4114,
      tp2: 4074,
      tp3: 4039,
    });
    expect(text).toContain('#XAUUSD');
    expect(text).toContain('SELL');
    expect(text).toContain('4130');
    expect(text).toContain('TP1\u20e3 4114');
    expect(text).toContain('SL 4140.00❌');
    expect(text).not.toContain('reason');
    expect(text).not.toContain('green H4');
    expect(text).not.toContain('Strategy');
  });

  it('includes strategy label when provided', () => {
    const text = formatTelegramSignalAlert({
      strategyId: 'BREAKOUT_RETEST_FIB',
      symbol: 'XAUUSD',
      side: 'BUY',
      entry: 4050,
      stopLoss: 4040,
      tp1: 4060,
      tp2: 4070,
      tp3: 4080,
      strategyLabel: 'M15 Breakout Retest (Fib)',
    });
    expect(text).toContain('Strategy');
    expect(text).toContain('M15 Breakout Retest (Fib)');
  });
});

describe('formatTelegramGoldScalpAlert', () => {
  it('renders premium gold layout with targets and disclaimer', () => {
    const text = formatTelegramGoldScalpAlert({
      symbol: 'XAUUSD',
      side: 'BUY',
      entry: 4032,
      stopLoss: 4022,
      tp1: 4062.5,
      tp2: 4068,
      tp3: 4075.2,
      setupNote: 'red H4 close · entry next H4 open',
      alertOnly: true,
      showDisclaimer: true,
      sentAt: new Date('2026-11-05T08:45:00.000Z'),
    });
    expect(text).toContain('GOLD SCALP SIGNAL');
    expect(text).toContain('#XAUUSD');
    expect(text).toContain('4032');
    expect(text).toContain('4022');
    expect(text).toContain('TP①');
    expect(text).toContain('4062.5');
    expect(text).toContain('Red close');
    expect(text).toContain('Alert only');
    expect(text).toContain('DISCLAIMER');
    expect(text).toContain('SEBI');
  });

  it('uses strategy label setup line for non–Gold Scalp when note is empty', () => {
    const text = formatTelegramGoldScalpAlert({
      symbol: 'XAUUSD',
      side: 'BUY',
      entry: 3984.17,
      stopLoss: 3983.06,
      tp1: 4006.63,
      tp2: 4029.09,
      tp3: 4051.55,
      strategyLabel: 'Range Trading (XAUUSD M5)',
      goldH4Default: false,
      showDisclaimer: false,
    });
    expect(text).toContain('Range Trading (XAUUSD M5)');
    expect(text).not.toContain('Red close → next H4 open');
  });
});

describe('formatTelegramGoldTargetHitReply', () => {
  const base = {
    side: 'BUY' as const,
    symbol: 'XAUUSD',
    entry: 4032,
    price: 4061.2,
    tp1: 4035.2,
    tp2: 4038.2,
    tp3: 4041.2,
  };

  it('TP1 pips use TP1 target distance from entry', () => {
    const text = formatTelegramGoldTargetHitReply({ ...base, label: 'TP1 HIT' });
    expect(text).toBe('1 ST TP DONE WITH 32 PIPS ✅🔥🔥🚀🚀😍😍🦅🦅💸💸🎉🎉');
  });

  it('TP2 pips use TP2 target distance from entry', () => {
    const text = formatTelegramGoldTargetHitReply({ ...base, label: 'TP2 HIT' });
    expect(text).toBe('2 ND TP DONE WITH 62 PIPS ✅🔥🔥🚀🚀😍😍🦅🦅💸💸🎉🎉');
  });

  it('TP3 pips use TP3 target distance from entry', () => {
    const text = formatTelegramGoldTargetHitReply({ ...base, label: 'TP3 HIT' });
    expect(text).toBe('3 RD TP DONE WITH 92 PIPS ✅🔥🔥🚀🚀😍😍🦅🦅💸💸🎉🎉');
  });
});
