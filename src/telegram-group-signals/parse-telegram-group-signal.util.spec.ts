import { parseTelegramGroupSignal } from './parse-telegram-group-signal.util';

const baseMeta = {
  groupId: '-1001',
  groupName: 'Gold Signals',
  messageId: 1250,
  senderId: '98765',
  messageTimestamp: 1_700_000_000,
  ingestKind: 'live' as const,
};

function parse(text: string) {
  return parseTelegramGroupSignal({ ...baseMeta, text, messageId: baseMeta.messageId + Math.random() });
}

describe('parseTelegramGroupSignal', () => {
  it('accepts entry without SL or TP only for smart orders', () => {
    const text = '#XAUUSD BUY 4000';
    const smart = parseTelegramGroupSignal({ ...baseMeta, text, allowEntryOnly: true });
    expect(smart).toMatchObject({
      direction: 'BUY', entry: { type: 'FIXED', price: 4000 }, stopLoss: null, targets: [],
    });
    expect(parse(text)).toMatchObject({ rejected: true });
  });

  it('rejects a market signal without an entry for smart orders', () => {
    const smart = parseTelegramGroupSignal({
      ...baseMeta, text: '#XAUUSD BUY MARKET', allowEntryOnly: true,
    });
    expect(smart).toMatchObject({ rejected: true });
  });

  it('parses Format A BUY XAUUSD', () => {
    const out = parse(`#XAUUSD BUY 3865\nTP1 3910\nTP2 3920\nSL 3855`);
    expect('rejected' in out).toBe(false);
    if ('rejected' in out) return;
    expect(out.symbol).toBe('XAUUSD');
    expect(out.direction).toBe('BUY');
    expect(out.entry).toMatchObject({ type: 'FIXED', price: 3865 });
    expect(out.targets).toHaveLength(2);
    expect(out.stopLoss).toBe(3855);
  });

  it('parses Format B SELL', () => {
    const out = parse(`BUY XAUUSD @ 3865\nTARGET 1: 3910\nTARGET 2: 3920\nSTOP LOSS: 3855`);
    expect('rejected' in out).toBe(false);
  });

  it('parses Format C entry zone', () => {
    const out = parse(`XAUUSD SELL\nENTRY: 3870-3875\nTP: 3860\nSL: 3885`);
    expect('rejected' in out).toBe(false);
    if ('rejected' in out) return;
    expect(out.entry.type).toBe('ZONE');
    expect(out.entry.low).toBe(3870);
    expect(out.entry.high).toBe(3875);
    expect(out.direction).toBe('SELL');
  });

  it('normalizes GOLD symbol', () => {
    const out = parse(`#GOLD BUY 2400\nTP1 2410\nSL 2390`);
    expect('rejected' in out).toBe(false);
    if ('rejected' in out) return;
    expect(out.symbol).toBe('XAUUSD');
  });

  it('rejects missing SL', () => {
    const out = parse(`#XAUUSD BUY 3865\nTP1 3910`);
    expect(out).toMatchObject({ rejected: true });
  });

  it('rejects invalid prose', () => {
    const out = parse('Good morning traders!');
    expect(out).toMatchObject({ rejected: true, reason: expect.stringContaining('Not a trade signal') });
  });

  it('dedupe key is groupId + messageId (DB unique index)', () => {
    const a = parseTelegramGroupSignal({ ...baseMeta, text: '#XAUUSD BUY 3865\nTP1 3910\nSL 3855', messageId: 99 });
    const b = parseTelegramGroupSignal({ ...baseMeta, text: '#XAUUSD BUY 3865\nTP1 3910\nSL 3855', messageId: 99 });
    expect('rejected' in a).toBe(false);
    expect('rejected' in b).toBe(false);
    if ('rejected' in a || 'rejected' in b) return;
    expect(a.source.messageId).toBe(b.source.messageId);
    expect(a.source.groupId).toBe(b.source.groupId);
  });

  it('supports multiple targets up to TP5', () => {
    const out = parse(`#XAUUSD SELL 3820\nTP1 3810\nTP2 3805\nTP3 3800\nTP4 3795\nTP5 3790\nSL 3830`);
    if ('rejected' in out) throw new Error('expected signal');
    expect(out.targets.length).toBe(5);
  });

  it('parses emoji TP lines and SL with cross (Format A SELL)', () => {
    const out = parse(`#XAUUSD SELL 3820

TP1️⃣ 3788

TP2️⃣ 3766

SL 3830❌`);
    if ('rejected' in out) throw new Error(`expected signal: ${out.reason}`);
    expect(out.symbol).toBe('XAUUSD');
    expect(out.direction).toBe('SELL');
    expect(out.entry).toMatchObject({ type: 'FIXED', price: 3820 });
    expect(out.targets).toEqual(
      expect.arrayContaining([
        { target: 1, price: 3788 },
        { target: 2, price: 3766 },
      ]),
    );
    expect(out.stopLoss).toBe(3830);
  });

  it('parses without hash when Telegram strips hashtag entity', () => {
    const out = parse(`XAUUSD SELL 3820\nTP1 3788\nSL 3830`);
    if ('rejected' in out) throw new Error(out.reason);
    expect(out.direction).toBe('SELL');
    expect(out.entry.price).toBe(3820);
  });

  it('parses SELL before symbol', () => {
    const out = parse(`SELL XAUUSD 3820\nTP1 3788\nSL 3830`);
    if ('rejected' in out) throw new Error(out.reason);
    expect(out.direction).toBe('SELL');
  });

  it('parses fullwidth hash', () => {
    const out = parse(`＃XAUUSD SELL 3820\nTP1 3788\nSL 3830`);
    if ('rejected' in out) throw new Error(out.reason);
    expect(out.symbol).toBe('XAUUSD');
  });

  it('parses TP with space before price (no TP1 label)', () => {
    const out = parse(`GOLD SELL 3832\nTP 3828\nTP 3825\nSL 3840`);
    if ('rejected' in out) throw new Error(out.reason);
    expect(out.direction).toBe('SELL');
    expect(out.targets.length).toBeGreaterThanOrEqual(2);
  });

  it('parses slash entry 3678/83 with keycap TPs (channel format)', () => {
    const out = parse(`#XAUUSD SELL 3678/83

TP1⃣ 3656

TP2⃣ 3592

TP3⃣ 3454

SL 3690❌`);
    if ('rejected' in out) throw new Error(`expected signal: ${out.reason}`);
    expect(out.symbol).toBe('XAUUSD');
    expect(out.direction).toBe('SELL');
    expect(out.entry).toMatchObject({ type: 'FIXED', price: 3678 });
    expect(out.stopLoss).toBe(3690);
    expect(out.targets).toEqual(
      expect.arrayContaining([
        { target: 1, price: 3656 },
        { target: 2, price: 3592 },
        { target: 3, price: 3454 },
      ]),
    );
  });
});