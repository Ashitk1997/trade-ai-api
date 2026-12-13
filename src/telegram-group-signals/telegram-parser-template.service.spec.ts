import { Types } from 'mongoose';
import { TelegramParserTemplateService } from './telegram-parser-template.service';
import { learnParserTemplate } from './telegram-parser-template.util';

const owner = new Types.ObjectId().toHexString();

function serviceWith(rows: Array<{ name: string; groupIds: string[]; sample: string; selected: string; defaultSymbol?: string }>) {
  const docs = rows.map((r) => ({
    _id: new Types.ObjectId(),
    name: r.name,
    groupIds: r.groupIds,
    defaultSymbol: r.defaultSymbol,
    rules: learnParserTemplate({ sampleMessage: r.sample, selectedText: r.selected, roles: [null, 'sl', 'tp'] }).rules,
  }));
  const chain = { sort: () => chain, select: () => chain, lean: () => chain, exec: async () => docs };
  const model = { find: jest.fn(() => chain) };
  return { service: new TelegramParserTemplateService(model as never), model };
}

const base = {
  groupName: 'G',
  messageId: 7,
  senderId: '1',
  messageTimestamp: 1_700_000_000,
  ingestKind: 'live' as const,
};

describe('TelegramParserTemplateService.parseSignal', () => {
  it('uses a template for its group and fills the source', async () => {
    const { service } = serviceWith([
      { name: 'Vip', groupIds: ['-100123'], sample: 'Gold buy now 4000\nExit 3990\nGoal 4010', selected: 'buy now 4000\nExit 3990\nGoal 4010', defaultSymbol: 'XAUUSD' },
    ]);
    const res = await service.parseSignal(owner, { ...base, groupId: '-100123', text: 'Gold buy now 4100\nExit 4090\nGoal 4110' });
    expect('rejected' in res).toBe(false);
    if ('rejected' in res) return;
    expect(res).toMatchObject({
      symbol: 'XAUUSD',
      direction: 'BUY',
      entry: { type: 'FIXED', price: 4100 },
      stopLoss: 4090,
      source: { type: 'TELEGRAM', groupId: '-100123', messageId: 7 },
      status: 'RECEIVED',
    });
  });

  it('ignores templates of other groups and falls back to the built-in parser', async () => {
    const { service } = serviceWith([
      { name: 'Vip', groupIds: ['-100999'], sample: 'buy now 4000\nExit 3990\nGoal 4010', selected: 'buy now 4000\nExit 3990\nGoal 4010', defaultSymbol: 'XAUUSD' },
    ]);
    const res = await service.parseSignal(owner, {
      ...base,
      groupId: '-100123',
      text: 'XAUUSD BUY 4000\nSL 3990\nTP1 4010',
    });
    expect('rejected' in res).toBe(false);
  });

  it('reports the template reason when both the template and the built-in parser fail', async () => {
    const { service } = serviceWith([
      { name: 'Vip', groupIds: [], sample: 'buy now 4000\nExit 3990\nGoal 4010', selected: 'buy now 4000\nExit 3990\nGoal 4010', defaultSymbol: 'XAUUSD' },
    ]);
    const res = await service.parseSignal(owner, { ...base, groupId: '-1', text: 'buy now 4000\nExit 4010\nGoal 4020' });
    expect(res).toMatchObject({ rejected: true, reason: 'Template "Vip": BUY: stop loss must be below entry.' });
  });

  it('caches templates per owner', async () => {
    const { service, model } = serviceWith([]);
    await service.parseForGroup(owner, '-1', 'x');
    await service.parseForGroup(owner, '-1', 'y');
    expect(model.find).toHaveBeenCalledTimes(1);
  });
});
