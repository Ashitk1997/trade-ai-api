import { parseTelegramGroupSignal } from './parse-telegram-group-signal.util';
import {
  buildSourceMessageKey,
  classifyEdit,
  diffSignalSummaries,
  summarizeSignal,
} from './telegram-signal-revision.util';

function parse(text: string, messageId = 10) {
  return parseTelegramGroupSignal({
    text,
    groupId: '-1001234',
    groupName: 'Gold calls',
    messageId,
    senderId: '42',
    messageTimestamp: 1_765_000_000,
    ingestKind: 'live',
  });
}

function summary(text: string) {
  const parsed = parse(text);
  if ('rejected' in parsed) throw new Error(`expected a signal, got: ${parsed.reason}`);
  return summarizeSignal(parsed);
}

describe('signal revisions', () => {
  it('builds a stable source message key', () => {
    expect(buildSourceMessageKey(' -1001234 ', 77)).toBe('tg:-1001234:77');
  });

  it('parses the brief examples into summaries', () => {
    expect(summary('XAUUSD BUY 4000\nSL 3990\nTP1 4010\nTP2 4020')).toMatchObject({
      symbol: 'XAUUSD',
      direction: 'BUY',
      stopLoss: 3990,
      targets: [4010, 4020],
    });
    expect(summary('XAUUSD SELL 4062\nSL 4070\nTP1 4024\nTP2 3996')).toMatchObject({
      symbol: 'XAUUSD',
      direction: 'SELL',
      stopLoss: 4070,
      targets: [4024, 3996],
    });
  });

  it('detects an SL edit and a TP edit', () => {
    const before = summary('XAUUSD BUY 4000\nSL 3990\nTP1 4010\nTP2 4020');
    const after = summary('XAUUSD BUY 4000\nSL 3995\nTP1 4010\nTP2 4030');
    const changes = diffSignalSummaries(before, after);
    expect(changes).toEqual(['stopLoss', 'targets']);
    expect(classifyEdit({ originalWasSignal: true, editedIsSignal: true, changes })).toBe('signal_modified');
  });

  it('reports no trading change when only formatting changed', () => {
    const before = summary('XAUUSD BUY 4000\nSL 3990\nTP1 4010\nTP2 4020');
    const after = summary('XAUUSD BUY 4000\n\nSL 3990\nTP1 4010\nTP2 4020\n🔥');
    const changes = diffSignalSummaries(before, after);
    expect(changes).toEqual([]);
    expect(classifyEdit({ originalWasSignal: true, editedIsSignal: true, changes })).toBe('no_trading_change');
  });

  it('classifies cancellations and messages that became signals', () => {
    expect(classifyEdit({ originalWasSignal: true, editedIsSignal: false, changes: [] })).toBe('signal_invalidated');
    expect(classifyEdit({ originalWasSignal: false, editedIsSignal: true, changes: [] })).toBe('became_signal');
    expect(classifyEdit({ originalWasSignal: false, editedIsSignal: false, changes: [] })).toBe('not_a_signal');
    expect('rejected' in parse('Signal cancelled, wait for next setup')).toBe(true);
  });
});
