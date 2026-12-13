import { closestWaitToAlert, summarizeMarketBias } from './market-bias.util';
import type { MarketPulseResult } from './fusion.service';

describe('market-bias.util', () => {
  it('picks closest WAIT row to threshold', () => {
    const closest = closestWaitToAlert(
      [
        {
          symbol: 'XAUUSD',
          timeframe: '15m',
          decision: 'WAIT',
          finalScore: 6.2,
          technicalScore: 0,
          newsScore: 0,
          socialScore: 0,
          technicalPerTf: {},
          newsItems: [],
          socialDetail: '',
          pulseSummary: '',
        },
        {
          symbol: 'BTCUSD',
          timeframe: '5m',
          decision: 'WAIT',
          finalScore: 2,
          technicalScore: 0,
          newsScore: 0,
          socialScore: 0,
          technicalPerTf: {},
          newsItems: [],
          socialDetail: '',
          pulseSummary: '',
        },
      ],
      7,
    );
    expect(closest?.symbol).toBe('XAUUSD');
    expect(closest?.neededSide).toBe('BUY');
    expect(closest?.pointsAway).toBe(0.8);
  });

  it('adds actionable copy when all WAIT', () => {
    const pulse: MarketPulseResult = {
      evaluatedAt: new Date().toISOString(),
      marketPulse: '',
      symbols: [
        {
          symbol: 'XAUUSD',
          timeframe: '15m',
          decision: 'WAIT',
          finalScore: -6,
          technicalScore: 0,
          newsScore: 0,
          socialScore: 0,
          technicalPerTf: {},
          newsItems: [],
          socialDetail: '',
          pulseSummary: 'x',
        },
      ],
    };
    const bias = summarizeMarketBias(pulse, 7);
    expect(bias.action_mr).toMatch(/INTEL|अलर्ट|WAIT/);
    expect(bias.closestToSignal?.neededSide).toBe('SELL');
  });
});