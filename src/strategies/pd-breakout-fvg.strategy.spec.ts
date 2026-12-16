import { d1, day, flatBars, MON, Ohlc, TUE } from '../liquidity-sweep-fvg/core/__fixtures__/candles';
import { resolveLsfSettings } from '../liquidity-sweep-fvg/core';
import { isDemoServer, PdLimitRunnerDeps, runPdLimitCycle } from '../liquidity-sweep-fvg/pd-limit-order.runner';
import { pdLimitComment, planPdLimitActions } from '../liquidity-sweep-fvg/pd-limit-orders';
import { buildBacktestReport, resolveBacktestRunPreset } from './backtest-report';
import { buildChartData } from './chart-data.builder';
import { PD_FVG_D1_TF, runPdSweepFvgEngine, setupsFromEngine } from './pd-fvg-fib-vp.strategy';
import { mergeStrategyParams, visibleStrategyCatalog } from './strategy-catalog';

const ID = 'PDH_PDL_BREAKOUT_FVG';
const NOW = TUE + 3 * 86_400;
const DAILY = [d1(MON, 2050, 2000), d1(TUE, 2060, 1940)];

/** PDL 2000: b1 closes below it, bearish FVG 1988–1992 confirmed at b3, SELL 1988 fills at b4. */
const SELL_HEAD: Ohlc[] = [
  [2010, 2012, 2005, 2006],
  [2006, 2007, 1992, 1994],
  [1994, 1995, 1985, 1986],
  [1986, 1988, 1980, 1982],
  [1982, 1989, 1979, 1980],
];
/** PDH 2050: b1 closes above it, bullish FVG 2058–2062 confirmed at b3, BUY 2062 fills at b4. */
const BUY_HEAD: Ohlc[] = [
  [2040, 2045, 2038, 2044],
  [2044, 2058, 2043, 2056],
  [2056, 2065, 2055, 2064],
  [2064, 2070, 2062, 2068],
  [2068, 2071, 2061, 2070],
];

const bars = (head: Ohlc[], filler: number) => [...flatBars(MON, 92, 2025), ...day(TUE, head, filler)];
const run = (head: Ohlc[], filler: number, params = {}, options = {}) =>
  runPdSweepFvgEngine(bars(head, filler), mergeStrategyParams(ID, params), 'XAUUSD', DAILY, { nowSec: NOW, ...options });

describe('PDH_PDL_BREAKOUT_FVG', () => {
  it('sells the bearish FVG after a close below PDL: SL 10, TP2 20', () => {
    const result = run(SELL_HEAD, 1967.5);
    expect(result.sweeps[0]).toMatchObject({ direction: 'PDL', kind: 'BREAKOUT' });
    expect(result.signals[0]).toMatchObject({
      side: 'SELL', entry: 1988, initialStopLoss: 1998, takeProfit: 1968, takeProfits: [1978, 1968, 1958, 1948],
    });
    const [setup] = setupsFromEngine(result);
    expect(setup).toMatchObject({ side: 'SELL', exit: 'TP', exitTarget: 2 });
    expect(setup.reason).toContain('Close below PDL 2000');
  });

  it('buys the bullish FVG after a close above PDH', () => {
    const result = run(BUY_HEAD, 2081.5);
    expect(result.signals[0]).toMatchObject({ side: 'BUY', entry: 2062, initialStopLoss: 2052, takeProfit: 2082 });
    expect(result.signals[0].trade?.exit).toBe('TP');
  });

  it('ignores a wick through the level that closes back inside', () => {
    const wick: Ohlc[] = [
      [2010, 2012, 2006, 2008],
      [2008, 2009, 1999, 2006],
      [2006, 2007, 2001, 2002],
      [2002, 2002.5, 2000.5, 2001],
    ];
    const result = run(wick, 2002);
    expect(result.sweeps).toHaveLength(0);
    expect(result.signals).toHaveLength(0);
  });

  it('moves the stop to entry after +1R', () => {
    const head: Ohlc[] = [...SELL_HEAD, [1980, 1981, 1975, 1976], [1976, 1990, 1975, 1985]];
    const result = run(head, 1985);
    expect(result.signals[0].trade).toMatchObject({ exit: 'SL', breakEven: true, points: 0 });
  });

  it('picks the logic from the strategy id, never from params', () => {
    expect(resolveLsfSettings(mergeStrategyParams('PDH_PDL_FVG_FIB', { pdSetupMode: 1, fixedStopPoints: 5 })))
      .toEqual(resolveLsfSettings(mergeStrategyParams('PDH_PDL_FVG_FIB', {})));
    expect(resolveLsfSettings(mergeStrategyParams('PDH_PDL_FVG_FIB', {}))).toMatchObject({ setupMode: 'SWEEP', fixedStopPoints: 0 });
    expect(resolveLsfSettings(mergeStrategyParams(ID, { pdSetupMode: 0 }))).toMatchObject({ setupMode: 'BREAKOUT', fixedStopPoints: 10 });
  });

  it('is listed, and reports every TP sheet with the typed SL', () => {
    expect(visibleStrategyCatalog().some((row) => row.id === ID)).toBe(true);
    const preset = resolveBacktestRunPreset(ID);
    expect(preset).toMatchObject({ timeframe: 15, defaultExit: 'TP2' });
    const report = buildBacktestReport({
      preset, symbol: 'XAUUSD', bars: bars(SELL_HEAD, 1967.5), d1Bars: DAILY, params: mergeStrategyParams(ID, {}),
      fromDate: '2026-01-06', toDate: '2026-01-06', fromSec: TUE, toSec: TUE + 86_399, lots: 0.01, usdInr: 1, rateSource: 'manual', spread: 0, slippage: 0,
      exitMode: 'TP2', maxStopLossPoints: 8, loadedAt: new Date(NOW * 1000).toISOString(),
    });
    expect(report.trades).toHaveLength(1);
    expect(report.trades[0]).toMatchObject({ side: 'SELL', stopLoss: 1996 });
  });

  it('draws the break and trade levels on the chart', () => {
    const chart = buildChartData({ strategyId: ID, symbol: 'XAUUSD', timeframe: 15, bars: bars(SELL_HEAD, 1967.5), params: mergeStrategyParams(ID, {}), d1Bars: DAILY });
    expect(chart.markers.some((marker) => marker.text === 'PDL Break')).toBe(true);
    expect(chart.signalNote).toContain('broken');
  });
});

describe('PDH_PDL_BREAKOUT_FVG orders', () => {
  // SELL 1988 is still pending: price stays below it.
  const pending = [...flatBars(MON, 92, 2025), ...day(TUE, SELL_HEAD.slice(0, 4), 1980, 7)];
  const nowSec = TUE + 7 * 900;
  const params = mergeStrategyParams(ID, {});

  function cycle(serverName: string, demoOnly: boolean | undefined) {
    const placeOrder = jest.fn().mockResolvedValue({ execution: { order: 11 } });
    const deps = {
      brokerAccounts: { placeOrder, cancelOrCloseByTicket: jest.fn(), lookupOrderByComment: jest.fn(), modifyOrder: jest.fn() },
      connections: {
        priceHistory: jest.fn(async (_p: string, _t: string, q: { timeframe: number }) => (q.timeframe === PD_FVG_D1_TF ? DAILY : pending)),
        listPendingOrders: jest.fn().mockResolvedValue([]),
        listPositions: jest.fn().mockResolvedValue([]),
        accountSummary: jest.fn().mockResolvedValue({ marginMode: 'HEDGING', freeMargin: 1000 }),
        symbolSpecification: jest.fn().mockResolvedValue({ volumeMin: 0.01, volumeMax: 10, volumeStep: 0.01 }),
        invalidateTerminalPositionReads: jest.fn(),
      },
    } as unknown as PdLimitRunnerDeps;
    const result = runPdLimitCycle(deps, {
      ownerId: 'o', accountId: 'a', symbol: 'XAUUSD', volume: 0.01, params, records: [], demoOnly, nowSec,
      account: { terminalId: 't', platform: 'MT5', serverName, liveTradingEnabled: true, tradingMode: 'LIVE' } as never,
      tick: { bid: 1980, ask: 1980.3 }, persist: async () => undefined, log: () => undefined,
    });
    return result.then((value) => ({ ...value, placeOrder }));
  }

  it('sends the limit order on a demo server', async () => {
    const { placeOrder, records } = await cycle('ECMarketsLtd-Demo', true);
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(placeOrder.mock.calls[0][2]).toMatchObject({ orderType: 'SELL_LIMIT', price: 1988, stopLoss: 1998, takeProfit: 1968 });
    expect(records[0].comment).toMatch(/^PDB-S-/);
    expect(records[0].comment.length).toBeLessThanOrEqual(31);
  });

  it.each(['ECMarketsLtd-Live', '10.0.0.1'])('never sends an order on %s; it only simulates', async (server) => {
    const { placeOrder, records, note } = await cycle(server, true);
    expect(placeOrder).not.toHaveBeenCalled();
    expect(records[0]).toMatchObject({ mode: 'PAPER', status: 'PENDING' });
    expect(note).toContain('demo accounts only');
  });

  it('does not restrict the sweep strategy', async () => {
    const { placeOrder } = await cycle('ECMarketsLtd-Live', undefined);
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(isDemoServer(undefined)).toBe(false);
  });

  it('cancels a pending order left by the other strategy', () => {
    const engine = runPdSweepFvgEngine(pending, params, 'XAUUSD', DAILY, { nowSec });
    const old = {
      signalId: 'FVG:XAUUSD:BULLISH:1:0', side: 'BUY' as const, dayKey: '2026-01-06', entry: 1, stopLoss: 1, takeProfit: 1, volume: 0.01,
      mode: 'LIVE' as const, status: 'PENDING' as const, ticket: 5, comment: pdLimitComment({ side: 'BUY', createdAt: 1, sequence: 0 }),
      createdAt: 0, expiresAt: Number.MAX_SAFE_INTEGER, updatedAt: 0,
    };
    const base = { engine, records: [old], nowSec, mode: 'LIVE' as const, periodSec: 900, expiryCandles: 30 };
    expect(planPdLimitActions({ ...base, breakout: true })).toContainEqual(expect.objectContaining({ kind: 'CANCEL', reason: 'strategy changed' }));
    expect(planPdLimitActions({ ...base, breakout: false }).some((action) => action.kind === 'CANCEL')).toBe(false);
  });
});
