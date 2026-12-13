jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: object) => target,
  Logger: class { warn() {} },
  OnModuleDestroy: class {},
}));
jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('ws', () => class MockWs {
  static OPEN = 1;
  readyState = 1;
  on() {}
  terminate() {}
  close() {}
});
import { ConfigService } from '@nestjs/config';
import { TerminalStreamRegistry } from '../brokers/terminal-stream-registry';
import { MrpcWebSocketService } from './mrpc-websocket.service';

describe('MrpcWebSocketService', () => {
  it('builds stream URLs with timer query params', () => {
    const config = { get: jest.fn((key: string) => (key === 'META_RPC_API_KEY' ? 'key' : '1000')) } as unknown as ConfigService;
    const service = new MrpcWebSocketService(config, new TerminalStreamRegistry());
    const profit = (service as unknown as { buildUrl: (s: string, id: string, key: string) => URL }).buildUrl.call(
      service,
      'OnPositionProfit',
      'terminal',
      'key',
    );
    expect(profit.searchParams.get('timerPeriodMilliseconds')).toBe('1000');
    expect(profit.pathname).toBe('/OnPositionProfit');
  });

  it('tracks attached broker accounts', () => {
    const config = { get: jest.fn().mockReturnValue('') } as unknown as ConfigService;
    const service = new MrpcWebSocketService(config, new TerminalStreamRegistry());
    service.attach({
      ownerId: 'o',
      accountId: 'a',
      terminalId: 't',
      accountLogin: '1',
      brokerName: 'b',
    });
    expect(service.isAttached('a')).toBe(true);
    service.attach({
      ownerId: 'o',
      accountId: 'a2',
      terminalId: 't',
      accountLogin: '2',
      brokerName: 'b',
    });
    expect(service.isAttached('a2')).toBe(true);
    expect(service.isAttached('a')).toBe(true);
    service.detach('a');
    expect(service.isAttached('a')).toBe(false);
    service.detach('a2');
    expect(service.isAttached('a2')).toBe(false);
  });
});