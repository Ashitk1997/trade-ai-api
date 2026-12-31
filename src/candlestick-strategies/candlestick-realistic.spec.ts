import 'reflect-metadata';
import { jest } from '@jest/globals';
import { validateSync } from 'class-validator';
import type { PriceBar } from '../strategies/strategy.types';
import { runCandlestickStrategyBacktest } from './candlestick-backtest.engine';
import { candlestickRealisticPoints } from './candlestick-realistic';
import { CandlestickStrategiesService } from './candlestick-strategies.service';
import { CandlestickBacktestDto } from './dto/candlestick-strategies.dto';

const HOUR = 3_600;
const START = Date.parse('2026-10-01T00:00:00Z') / 1000;
/** Waves of hourly candles with engulfing ones at the turns. */
const candles = (count: number, first = START): PriceBar[] => Array.from({ length: count }, (_, i) => {
  const price = (n: number) => 4_000 + 40 * Math.sin(n / 9) + 6 * Math.sin(n * 2.3);
  const [open, close] = [price(i), price(i + 1)];
  return { time: first + i * HOUR, timeUtc: first + i * HOUR, open, close, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1 };
});

function serviceOf(all: PriceBar[]) {
  const asked: Array<{ timeframe: number; fromTime?: number; toTime?: number }> = [];
  const service = Object.create(CandlestickStrategiesService.prototype) as CandlestickStrategiesService;
  Object.assign(service, {
    getConfig: async () => ({ symbol: 'XAUUSD', timeframe: '1H' }),
    connectedAccount: async () => ({ platform: 'MT5', terminalId: 't' }),
    connections: {
      priceHistory: async (_platform: string, _terminal: string, input: { timeframe: number; fromTime?: number; toTime?: number }) => {
        asked.push(input);
        if (input.timeframe < 60) return [];
        return all.filter((bar) => bar.time >= (input.fromTime ?? 0) && bar.time <= (input.toTime ?? Infinity));
      },
    },
  });
  return { service, asked };
}

describe('candlestick backtest dates and realistic result', () => {
  const all = candles(1_400);
  beforeAll(() => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ chart: { result: [{ meta: { regularMarketPrice: 93.58 } }] } }) } as Response);
  });
  afterAll(() => { jest.restoreAllMocks(); });
  const run = (service: CandlestickStrategiesService, dates: object) =>
    service.runBacktest('owner', 'BULLISH_ENGULFING', { symbol: 'XAUUSD', timeframe: '1H', lots: 0.01, ...dates } as CandlestickBacktestDto);

  it('keeps only trades entered on the chosen IST days', async () => {
    const whole = await run(serviceOf(all).service, {});
    const { service, asked } = serviceOf(all);
    const part = await run(service, { fromDate: '2026-10-20', toDate: '2026-11-05' });
    const from = Date.parse('2026-10-20T00:00:00+05:30') / 1000;
    const to = Date.parse('2026-11-05T23:59:59+05:30') / 1000;
    expect(part.trades.length).toBeGreaterThan(0);
    expect(part.trades.length).toBeLessThan(whole.trades.length);
    expect(part.trades.every((trade) => trade.entryTime >= from && trade.entryTime <= to)).toBe(true);
    expect(asked[0].fromTime).toBeLessThan(from);
    expect(part).toMatchObject({ fromDate: '2026-10-20', toDate: '2026-11-05', usdInr: 93.58 });
    expect(part.dataWarning).toBeUndefined();
    expect(part.report.totalTrades).toBeLessThanOrEqual(part.trades.length);
  });

  it('says so when the broker has no candles for the first part of the dates', async () => {
    expect((await run(serviceOf(all).service, { fromDate: '2026-09-01', toDate: '2026-11-05' })).dataWarning).toContain('start only on 2026-10-01');
  });

  it('refuses dates the wrong way round', async () => {
    await expect(run(serviceOf(all).service, { fromDate: '2026-11-05', toDate: '2026-10-20' })).rejects.toThrow('date range');
  });

  it('takes the spread off and leaves the original trades as they were', () => {
    const { trades } = runCandlestickStrategyBacktest('BULLISH_ENGULFING', 'XAUUSD', all, { timeframe: '1H' });
    const before = JSON.stringify(trades);
    const points = (spread: number) => candlestickRealisticPoints('XAUUSD', trades, all, [], { periodSec: HOUR, spread, lots: 0.01 });
    const [free, paid] = [points(0), points(0.3)];
    expect(free.length).toBeGreaterThan(0);
    free.forEach((row, i) => expect(paid[i].points).toBeCloseTo(row.points - 0.3, 8));
    expect(JSON.stringify(trades)).toBe(before);
  });

  it('dates: both or none', () => {
    const problems = (input: object) => validateSync(Object.assign(new CandlestickBacktestDto(), input)).map((error) => error.property);
    expect(problems({})).toEqual([]);
    expect(problems({ fromDate: '2026-10-01', toDate: '2026-10-02' })).toEqual([]);
    expect(problems({ fromDate: '2026-10-01' })).toEqual(['toDate']);
    expect(problems({ fromDate: '1 Oct', toDate: '2026-10-02' })).toEqual(['fromDate']);
  });
});
