import { AlertsService } from './alerts.service';
import { formatScalpTradeMessage } from './telegram-format';
import type { SymbolFusionResult } from '../sentiment/fusion.service';

const signal: SymbolFusionResult = {
  symbol: 'BTCUSD',
  timeframe: '15m',
  decision: 'BUY',
  finalScore: 8,
  technicalScore: 8,
  newsScore: 2,
  socialScore: 1,
  technicalPerTf: {},
  newsItems: [],
  socialDetail: '',
  pulseSummary: 'Bullish setup',
  entry: 4000,
  sl: 3995,
  tp1: 4010,
  signalStrategy: 'BREAKOUT_RETEST',
  learnedStrategy: 'BREAKOUT_RETEST',
  signalStrategySource: 'journal',
};

describe('strategy alert names', () => {
  it('labels the matched learned strategy in Telegram without changing trade details', () => {
    const text = formatScalpTradeMessage(signal);
    expect(text).toContain('STRATEGY: BREAKOUT RETEST');
    expect(text).toContain('#BTCUSD  🟢  BUY  4000.00');
    expect(text).toContain('Stop Loss       3995.00');
    expect(text).toContain('TP①  4010.00');
  });

  it('uses the learned name when the signal strategy is blank', () => {
    expect(formatScalpTradeMessage({ ...signal, signalStrategy: '  ' }))
      .toContain('STRATEGY: BREAKOUT RETEST');
  });

  it('keeps the existing Telegram title for non-journal alerts', () => {
    const text = formatScalpTradeMessage({ ...signal, signalStrategySource: 'ai' });
    expect(text).toContain('📊  BREAKOUT RETEST');
    expect(text).not.toContain('STRATEGY:');
  });

  it.each([
    ['journal', 'Strategy: BREAKOUT RETEST · BTCUSD BUY'],
    ['ai', 'BREAKOUT RETEST · BTCUSD BUY'],
  ] as const)('sends the correct push title for a %s signal', async (source, expected) => {
    const notifyOwner = jest.fn();
    const alertModel = {
      findOne: () => ({ select: () => ({ lean: async () => null }) }),
      create: async () => ({ _id: 'alert-id' }),
      updateMany: async () => undefined,
    };
    const fusion = {
      evaluateMarket: async () => ({
        symbols: [{ ...signal, signalStrategySource: source }],
        marketPulse: 'Bullish',
        bias: { bias: 'BULLISH', marketPulse: 'Bullish' },
      }),
    };
    const settings = { getOrCreate: async () => ({ pushEnabled: true, telegramEnabled: false }), symbolView: async () => ({ visible: () => true, enabled: [] }) };
    const service = new AlertsService(
      alertModel as never,
      fusion as never,
      {} as never,
      settings as never,
      { notifyOwner } as never,
      { get: () => undefined } as never,
      {} as never,
      { maybeExecuteNewAlert: jest.fn() } as never,
    );

    await service.runPipelineForOwner('owner');
    expect(notifyOwner).toHaveBeenCalledWith(
      'owner',
      expect.objectContaining({ title: expected, source: 'fusion-agent' }),
    );
  });
});
