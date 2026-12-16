jest.mock('@nestjs/mongoose', () => ({
  ...jest.requireActual('@nestjs/mongoose'),
  InjectModel: () => () => undefined,
}));
import { Types } from 'mongoose';
import { TelegramParserTemplateService } from './telegram-parser-template.service';
import { TelegramGroupSignalIngestService } from './telegram-group-signal-ingest.service';
import { learnParserTemplate } from './telegram-parser-template.util';

const owner = new Types.ObjectId().toHexString();
const GROUP = '-1004412061885';
const ALERT = '#BTCUSD  🟢  BUY  47787.00\nTimeframe: 5m\n\nStop Loss       47685.00  ❌\n\nTP①  47889.00\n\nTP②  47991.00';
const GOLD = '#XAUUSD SELL 3695/97\n\nTP1 3672\n\nTP2 3623\n\nSL 3705❌';
const GOLD_AS_ALERT = '#XAUUSD  🔴  SELL  3695.00\n\nStop Loss       3705.00  ❌\n\nTP①  3672.00';

const row = (name: string, sample: string, enabled: boolean, groupIds = [GROUP]) => ({
  _id: new Types.ObjectId(), name, enabled, groupIds,
  rules: learnParserTemplate({ sampleMessage: sample, selectedText: sample }).rules,
});

function setup(rows: ReturnType<typeof row>[], parent?: { text: string }) {
  const find = (f: { enabled?: boolean }) => {
    const chain: Record<string, unknown> = { exec: async () => rows.filter((r) => f.enabled === undefined || r.enabled === f.enabled) };
    chain.sort = chain.select = chain.lean = () => chain;
    return chain;
  };
  const templates = new TelegramParserTemplateService({ find } as never);
  const base = { symbol: 'BTCUSD', direction: 'BUY', stopLoss: 1, targets: [{ target: 1, price: 2 }], source: {} };
  const records = {
    findOne: (f: { messageId: number }) => ({ exec: async () => (parent && f.messageId === 1 ? { payload: base, rawMessage: parent.text } : null) }),
    create: async () => ({ _id: new Types.ObjectId(), save: jest.fn() }),
    findById: () => ({ select: () => ({ lean: async () => ({ tradeExecutions: [] }) }) }),
  };
  const trade = jest.fn();
  const notify = jest.fn();
  const ingest = new TelegramGroupSignalIngestService(
    records as never, { isSmartOrderActive: async () => false, maybeExecuteLive: trade } as never, { notifyOwner: notify } as never, templates,
  );
  const send = (text: string, groupId = GROUP, extra = {}) =>
    ingest.ingest({ ownerId: owner, groupId, groupName: 'G', messageId: 2, senderId: '1', messageTimestamp: 1, text, ingestKind: 'live', ...extra });
  return { send, trade, notify };
}

describe('template switch and auto-trade', () => {
  it('trades when the template is ON', async () => {
    const { send, trade } = setup([row('ALERT', ALERT, true)]);
    await send(ALERT);
    expect(trade).toHaveBeenCalledTimes(1);
  });

  it('OFF: the signal is kept and notified with the reason, but no order is placed', async () => {
    const { send, trade, notify } = setup([row('ALERT', ALERT, false)]);
    expect(await send(ALERT)).toMatchObject({ symbol: 'BTCUSD' });
    expect(trade).not.toHaveBeenCalled();
    expect(notify.mock.calls[0]![1].body).toContain('template "ALERT" is OFF');
  });

  it('one OFF and one ON in the same group: only the ON format trades', async () => {
    const { send, trade } = setup([row('ALERT', ALERT, false), row('GOLD', GOLD, true)]);
    await send(ALERT);
    await send(GOLD_AS_ALERT); // the OFF layout with another symbol: no template reads it
    expect(trade).not.toHaveBeenCalled();
    await send(GOLD);
    expect(trade).toHaveBeenCalledTimes(1);
  });

  it('does not touch other groups, even with an OFF template for all groups', async () => {
    const other = setup([row('ALERT', ALERT, false)]);
    await other.send(ALERT, '-100999');
    expect(other.trade).toHaveBeenCalledTimes(1);
    const all = setup([row('ALERT', ALERT, false, [])]);
    await all.send(GOLD, '-100999');
    expect(all.trade).toHaveBeenCalledTimes(1);
    await all.send(ALERT, '-100999');
    expect(all.trade).toHaveBeenCalledTimes(1);
  });

  it('a follow-up reply obeys the template of the signal it replies to', async () => {
    const rows = (on: boolean) => [row('ALERT', ALERT, on), row('GOLD', GOLD, false)];
    const on = setup(rows(true), { text: ALERT });
    await on.send('BUY again same level', GROUP, { replyToMessageId: 1 });
    const off = setup(rows(false), { text: ALERT });
    await off.send('BUY again same level', GROUP, { replyToMessageId: 1 });
    expect([on.trade.mock.calls.length, off.trade.mock.calls.length]).toEqual([1, 0]);
  });
});
