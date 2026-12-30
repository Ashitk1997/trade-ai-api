import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model } from 'mongoose';
import { AlertsService } from './alerts.service';
import { AlertEvent, AlertEventSchema } from './schemas/alert-event.schema';

/** Accounts without a Telegram group of their own share the server's default group. */
describe('Fusion AI Agent alerts in a shared Telegram group', () => {
  let mongo: MongoMemoryServer;
  let connection: Connection;
  let alerts: Model<AlertEvent>;
  const signal = { symbol: 'XAUUSD', timeframe: '5m', decision: 'BUY', finalScore: 8, newsItems: [], entry: 3500, sl: 3497, tp1: 3503, pulseSummary: '' };

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongo.getUri()).asPromise();
    alerts = connection.model(AlertEvent.name, AlertEventSchema);
    await alerts.init();
  }, 60_000);
  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });
  beforeEach(() => alerts.deleteMany({}));

  function service() {
    const sent: string[] = [];
    const bias: string[] = [];
    let symbols: unknown[] = [signal];
    const telegram = {
      resolveChatId: (chat?: string) => chat || '-1',
      sendAlert: async (_r: unknown, _p: unknown, _b: unknown, chat?: string) => { sent.push(chat || '-1'); return 100 + sent.length; },
      sendMarketBias: async (_b: unknown, chat?: string) => { bias.push(chat || '-1'); return true; },
    };
    const settings = {
      telegramOpen: async () => true,
      getOrCreate: async (id: string) => ({ telegramEnabled: true, pushEnabled: false, telegramChatId: id === 'own' ? '-2' : undefined }),
      symbolView: async () => ({ visible: () => true, enabled: [] }),
    };
    const fusion = { evaluateMarket: async () => ({ symbols, marketPulse: '', bias: { bias: 'BULLISH' } }) };
    const agent = new AlertsService(
      alerts as never, fusion as never, telegram as never, settings as never, {} as never, { get: () => undefined } as never,
      {} as never, { maybeExecuteNewAlert: async () => undefined } as never,
    );
    return { agent, sent, bias, show: (list: unknown[]) => { symbols = list; } };
  }

  it('sends an alert once to the default group, and to a group of its own', async () => {
    const { agent, sent } = service();
    for (const owner of ['a', 'b', 'c', 'own']) await agent.runPipelineForOwner(owner);
    for (const owner of ['a', 'b', 'c', 'own']) await agent.runPipelineForOwner(owner);
    expect(sent).toEqual(['-1', '-2']);
    const rows = await alerts.find().sort({ ownerId: 1 }).lean();
    expect(rows.map((row) => [row.ownerId, row.telegramMessageId, row.telegramRepeat ?? false])).toEqual([
      ['a', 101, false], ['b', 101, true], ['c', 101, true], ['own', 102, false],
    ]);
  });

  it('sends it again when the signal was away for a candle and came back, whichever account is first', async () => {
    const { agent, sent } = service();
    for (const owner of ['a', 'b']) await agent.runPipelineForOwner(owner);
    await alerts.updateMany({}, { $set: { signalEndedAt: new Date(Date.now() - 10 * 60_000) } });
    for (const owner of ['b', 'a']) await agent.runPipelineForOwner(owner);
    expect(sent).toEqual(['-1', '-1']);
  });

  it('sends the market bias once to a shared group', async () => {
    const { agent, bias, show } = service();
    show([{ ...signal, decision: 'WAIT' }]);
    for (const owner of ['a', 'b', 'own']) await agent.runPipelineForOwner(owner);
    expect(bias).toEqual(['-1', '-2']);
  });
});
