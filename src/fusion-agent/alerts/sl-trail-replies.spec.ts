import { AlertOutcomeService } from './alert-outcome.service';
import { untilBackAtEntry } from './alert-outcome.util';
import { buildAgentReport } from './daily-report-png';

const bar = (h: number, l: number, c: number) => ({ h, l, c });

describe('Fusion AI Agent: SL trail in alert replies', () => {
  const setup = (slTrail?: boolean) => {
    const alert: Record<string, any> = {
      _id: 'a', ownerId: 'o', symbol: 'XAUUSD', timeframe: '5m', decision: 'BUY', entry: 4000, signalEntry: 4000, sl: 3990, tp1: 4010, tp2: 4020, tp3: 4030,
      telegramMessageId: 5, telegramSentAt: new Date(), createdAt: new Date(), slTrail,
    };
    const replies: Array<Record<string, any>> = [];
    let price = { high: 0, low: 0, close: 0 };
    const model = {
      find: () => ({ limit: () => ({ lean: async () => (alert.telegramSlAt ? [] : [{ ...alert }]) }) }),
      findOneAndUpdate: async (_f: unknown, update: { $set: object }) => Object.assign(alert, update.$set),
    };
    const service = new AlertOutcomeService(
      model as never, { configured: true, replyAlertOutcome: async (input: Record<string, any>) => { replies.push(input); return true; } } as never,
      { latest: async () => price } as never, { telegramOpen: async () => true, getOrCreate: async () => ({}) } as never,
      { get: () => 'x' } as never, {} as never,
    );
    service.refreshTradeOutcomes = async () => 0;
    return { alert, replies, at: (high: number, low: number, close: number) => { price = { high, low, close }; return service.checkOpenAlerts(); } };
  };

  it('on: TP1 says the SL moved, and the next SL is the one at the entry', async () => {
    const { alert, replies, at } = setup(true);
    await at(4011, 4004, 4006);
    expect(replies[0]).toMatchObject({ kind: 'TP1', slMovedTo: 4000 });
    await at(4006, 3998, 3999);
    expect(replies[1]).toMatchObject({ kind: 'SL', level: 4000, slAtEntry: true });
    expect(alert.exitPrice).toBe(4000);
    expect(buildAgentReport('2026-12-30', [alert as never]).rows[0]).toMatchObject({ result: 'SL at entry', points: 0 });
  });

  it('off: as before, the old SL counts', async () => {
    const { replies, at } = setup();
    await at(4011, 4004, 4006);
    expect(replies[0].slMovedTo).toBeUndefined();
    await at(4006, 3998, 3999);
    expect(replies).toHaveLength(1);
    await at(3995, 3985, 3989);
    expect(replies[1]).toMatchObject({ kind: 'SL', level: 3990, slAtEntry: false });
  });

  it('on, before TP1: the old SL counts', async () => {
    const { replies, at } = setup(true);
    await at(4006, 3998, 3999);
    expect(replies).toHaveLength(0);
    await at(3995, 3985, 3989);
    expect(replies[0]).toMatchObject({ kind: 'SL', level: 3990 });
  });

  it('candles after the return to the entry do not count', () => {
    const candles = [bar(4005, 3995, 3999), bar(4011, 3999, 4001), bar(4004, 3998, 3999), bar(4040, 4000, 4035)];
    expect(untilBackAtEntry('BUY', 4000, 4010, candles)).toHaveLength(3);
    expect(untilBackAtEntry('BUY', 4000, 4100, candles)).toHaveLength(4);
  });
});

describe('Fusion AI Agent: outcome refresh', () => {
  it('runs once at a time', async () => {
    let reads = 0;
    const model = { find: () => ({ sort: () => ({ limit: () => ({ lean: async () => { reads += 1; return []; } }) }) }) };
    const service = new AlertOutcomeService(model as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    await Promise.all([service.refreshTradeOutcomes(), service.refreshTradeOutcomes()]);
    expect(reads).toBe(1);
    await service.refreshTradeOutcomes();
    expect(reads).toBe(2);
  });
});
