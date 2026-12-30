import { strategyResults } from './strategy-results';

describe('strategyResults', () => {
  const at = (text: string) => new Date(text);
  const name = (id: string) => (id === 'GOLD_SCALP' ? 'Gold scalp' : undefined);

  it('gives win rate, net, profit factor and drawdown, per strategy and in total', () => {
    const result = strategyResults([
      { strategyId: 'B', pips: -20, closedAt: at('2026-12-02T10:00:00Z') },
      { strategyId: 'GOLD_SCALP', pips: 30, closedAt: at('2026-12-01T10:00:00Z') },
      { strategyId: 'GOLD_SCALP', pips: -10, closedAt: at('2026-12-03T10:00:00Z') },
      { pips: 0, closedAt: at('2026-12-04T10:00:00Z') },
    ], name);
    expect(result).toMatchObject({ trades: 4, wins: 1, winRate: 25, net: 0, profitFactor: 1, maxDrawdown: 30 });
    expect(result.byStrategy).toEqual([
      { id: 'GOLD_SCALP', name: 'Gold scalp', trades: 2, wins: 1, winRate: 50, net: 20, profitFactor: 3 },
      { id: 'OTHER', name: 'Manual / other', trades: 1, wins: 0, winRate: 0, net: 0, profitFactor: null },
      { id: 'B', name: 'B', trades: 1, wins: 0, winRate: 0, net: -20, profitFactor: 0 },
    ]);
  });

  it('puts trades on their IST day, oldest first, with the running total', () => {
    const result = strategyResults([
      { strategyId: 'A', pips: 5, closedAt: at('2026-12-01T19:00:00Z') }, // 00:30 IST on the 2nd
      { strategyId: 'A', pips: 10, closedAt: at('2026-12-01T18:00:00Z') }, // 23:30 IST on the 1st
    ], name);
    expect(result.daily).toEqual([
      { day: '2026-12-01', trades: 1, net: 10, cumulative: 10 },
      { day: '2026-12-02', trades: 1, net: 5, cumulative: 15 },
    ]);
  });

  it('gives the closing hour (IST), how trades ended and what was missed at the best price', () => {
    const result = strategyResults([
      { strategyId: 'A', pips: 20, highPips: 50, exitReason: 'TP1', closedAt: at('2026-12-01T10:00:00Z') }, // 15:30 IST
      { strategyId: 'A', pips: -10, exitReason: 'SL', closedAt: at('2026-12-02T09:45:00Z') }, // 15:15 IST
      { strategyId: 'A', pips: -10, highPips: 5, exitReason: 'SL', closedAt: at('2026-12-02T20:00:00Z') }, // 01:30 IST
    ], name);
    expect(result.byHour).toEqual([{ hour: 1, trades: 1, wins: 0, net: -10 }, { hour: 15, trades: 2, wins: 1, net: 10 }]);
    expect(result.exits).toEqual([
      { reason: 'SL', label: 'Stop loss', count: 2, net: -20 }, { reason: 'TP1', label: 'First target', count: 1, net: 20 },
    ]);
    expect(result.high).toEqual({ trades: 2, missed: 45 });
  });

  it('leaves out trades without a result, and is empty without trades', () => {
    expect(strategyResults([{ strategyId: 'A', closedAt: at('2026-12-01T10:00:00Z') }], name))
      .toEqual({ trades: 0, wins: 0, winRate: 0, net: 0, profitFactor: null, maxDrawdown: 0, byStrategy: [], daily: [], byHour: [], exits: [], high: { trades: 0, missed: 0 } });
  });
});
