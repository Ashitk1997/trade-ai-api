import { runCandlestickStrategyBacktest } from '../candlestick-strategies/candlestick-backtest.engine';
import { CANDLESTICK_STRATEGY_IDS } from '../candlestick-strategies/candlestick-strategy.types';
import { bothSidesFixture, d1, day, flatBars, MON, Ohlc, TUE } from '../liquidity-sweep-fvg/core/__fixtures__/candles';
import { buildBacktestReport, resolveBacktestRunPreset } from './backtest-report';
import { mergeStrategyParams } from './strategy-catalog';
import { PriceBar, StrategyId } from './strategy.types';

/** Deterministic gold-like walk with trends, so breakouts and patterns both appear. */
function walk(count: number): PriceBar[] {
  let seed = 7;
  const random = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  let price = 2_000;
  return Array.from({ length: count }, (_, i) => {
    const open = price;
    const close = open + (random() - 0.5) * 8 + Math.sin(i / 40) * 1.5;
    price = close;
    return {
      time: 1_767_571_200 + i * 900,
      open,
      high: Math.max(open, close) + random() * 2,
      low: Math.min(open, close) - random() * 2,
      close,
    };
  });
}

function report(strategyId: StrategyId, bars: PriceBar[], maxStopLossPoints?: number, d1Bars?: PriceBar[]) {
  return buildBacktestReport({
    preset: { ...resolveBacktestRunPreset(strategyId), timeframe: 15 },
    symbol: 'XAUUSD',
    params: mergeStrategyParams(strategyId, {}),
    bars,
    d1Bars,
    fromDate: '2000-01-01',
    toDate: '2100-01-01',
    fromSec: 0,
    toSec: bars[bars.length - 1].time + 900,
    lots: 0.01,
    usdInr: 1,
    rateSource: 'manual',
    spread: 0,
    slippage: 0,
    exitMode: 'ALL',
    loadedAt: '2026-12-15T00:00:00.000Z',
    maxStopLossPoints,
  });
}

const distance = (t: { entry: number; stopLoss: number }) => Math.abs(t.entry - t.stopLoss);

describe('backtest with a max SL typed by the user', () => {
  const bars = walk(1_500);

  it.each(['VOLATILITY_BREAKOUT', 'BREAKOUT_RETEST_FIB', 'EMA_CROSS'] as StrategyId[])(
    '%s never has a stop wider than the typed SL, on any sheet',
    (strategyId) => {
      const result = report(strategyId, bars, 3);
      expect(result.trades.length).toBeGreaterThan(0);
      for (const trade of [...result.trades, ...(result.exitResults ?? []).flatMap((sheet) => sheet.trades)]) {
        expect(distance(trade)).toBeLessThanOrEqual(3.011);
      }
    },
  );

  it('keeps a strategy SL that is already inside the limit', () => {
    const own = report('EMA_CROSS', bars);
    const limited = report('EMA_CROSS', bars, 10);
    expect(own.trades.length).toBeGreaterThan(0);
    expect(distance(own.trades[0])).toBeCloseTo(5, 2);
    expect(limited.trades).toEqual(own.trades);
  });

  it('PDH/PDL sweep keeps the 3 and 4 point FVG stops under a max of 10', () => {
    const fixture = bothSidesFixture();
    const run = (max?: number) => report('PDH_PDL_FVG_FIB', fixture.bars, max, fixture.daily);
    expect(run().trades.map(distance).sort()).toEqual([3, 4]);
    expect(run(10).trades.map(distance).sort()).toEqual([3, 4]);
    expect(run(3.5).trades.map(distance).sort()).toEqual([3, 3.5]);
    expect(run(10).historyNote).toContain('never wider than 10 points');
  });

  it('PDH/PDL sweep takes a setup with a 14 point FVG and moves its SL to 10', () => {
    const rows: Ohlc[] = [
      [2025, 2028, 2022, 2024],
      [2010, 2012, 1995, 2005],
      [2006, 2028, 2004, 2027],
      [2028, 2032, 2026, 2031],
      [2031, 2032, 2025, 2030],
    ];
    const result = report('PDH_PDL_FVG_FIB', [...flatBars(MON, 92, 2025), ...day(TUE, rows, 2030)], undefined, [d1(MON, 2050, 2000), d1(TUE, 2060, 1990)]);
    expect(result.trades[0]).toMatchObject({ side: 'BUY', entry: 2026, stopLoss: 2016 });
  });

  it('candlestick patterns are capped and keep narrower stops', () => {
    const run = (maxStopLossPoints?: number) => CANDLESTICK_STRATEGY_IDS.flatMap(
      (id) => runCandlestickStrategyBacktest(id, 'XAUUSD', bars, undefined, 0, { maxStopLossPoints }).trades,
    );
    const own = run().map((trade) => Math.abs(trade.entryPrice - trade.stopLoss));
    const limited = run(6).map((trade) => Math.abs(trade.entryPrice - trade.stopLoss));
    expect(own.some((points) => points > 6)).toBe(true);
    expect(own.some((points) => points < 6)).toBe(true);
    expect(limited).toHaveLength(own.length);
    limited.forEach((points, index) => expect(points).toBeCloseTo(Math.min(own[index], 6), 1));
  });
});
