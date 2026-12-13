import { Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { MetaRpcLiveTicksService } from '../brokers/metarpc-live-ticks.service';
import { TerminalStreamRegistry } from '../brokers/terminal-stream-registry';
import { MetaRpcTickStreamService } from './metarpc-tick-stream.service';

jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: object) => target,
  Logger: class { warn() {} debug() {} error() {} },
}));
jest.mock('@nestjs/mongoose', () => ({ InjectModel: () => () => undefined }));
jest.mock('../brokers/broker-account.schema', () => ({ BrokerAccount: class {} }));
jest.mock('../brokers/metarpc-adapter', () => ({ normalizeUnixSeconds: (value: number) => value }));
jest.mock('../brokers/metarpc-connection.service', () => ({ MetaRpcConnectionService: class {} }));
jest.mock('../brokers/metarpc-live-ticks.service', () => ({ MetaRpcLiveTicksService: class {} }));

describe('MetaRPC tick SSE', () => {
  it('shares stream ticks, preserves polling fallback and does not overwrite a newer stream tick', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
    try {
      const release = jest.fn();
      let listener: (tick: { bid: number; ask: number }) => void = () => undefined;
      const feed: MetaRpcLiveTicksService = Object.create(MetaRpcLiveTicksService.prototype);
      feed.subscribe = jest.fn((_terminal, _symbol, callback) => {
        listener = callback;
        return release;
      });
      let finishPoll: (value: { bid: number; ask: number }) => void = () => undefined;
      const connections: MetaRpcConnectionService = Object.create(MetaRpcConnectionService.prototype);
      connections.symbolInfoTickFallback = jest.fn()
        .mockImplementationOnce(() => new Promise((resolve) => { finishPoll = resolve; }))
        .mockResolvedValue({ bid: 80, ask: 81 });
      const account = { platform: 'MT5', connectionStatus: 'CONNECTED', terminalId: 'terminal-a' };
      const findOne = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue(account) });
      const accounts: Model<BrokerAccount> = Object.create(Model);
      Object.defineProperty(accounts, 'findOne', { value: findOne });
      const registry = new TerminalStreamRegistry();
      const service = new MetaRpcTickStreamService(connections, feed, registry, accounts);
      const events: Array<Record<string, unknown>> = [];
      const ownerId = new Types.ObjectId().toString();
      const accountId = new Types.ObjectId().toString();
      const subscription = service.stream(ownerId, accountId, 'XAUUSD').subscribe((event) => {
        events.push(JSON.parse(String(event.data)));
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(findOne.mock.calls[0][0]._id).toBe(accountId);
      expect(findOne.mock.calls[0][0].ownerId.toString()).toBe(ownerId);
      listener({ bid: 100, ask: 101 });
      finishPoll({ bid: 80, ask: 81 });
      await Promise.resolve();
      await Promise.resolve();
      expect(events.filter((event) => event.source === 'poll' && event.bid)).toHaveLength(0);
      expect(events.find((event) => event.source === 'stream' && event.bid === 100)).toBeDefined();
      // Stream goes stale after 5 s; the next 3 s poll (at 6 s) falls back to polling.
      await jest.advanceTimersByTimeAsync(6_000);
      expect(events.find((event) => event.source === 'poll' && event.bid === 80)).toBeDefined();
      registry.closeTerminal('terminal-a');
      expect(subscription.closed).toBe(true);
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
