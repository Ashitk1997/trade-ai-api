import { indiaBacktestModel } from '../backtest/backtest-export';
import { backtestFile } from '../backtest/backtest-file';
import type { Backtest } from '../backtest/backtest.schema';
import type { BacktestTrade } from '../backtest/report';
import { istClock } from '../market/session';
import type { Bar } from '../strategy/strategy.types';
import { fusionBacktestReport, simulateFusion } from './fusion-backtest';
import { fusionBacktestModel } from './fusion-backtest-export';
import type { IndiaFusionBacktest } from './fusion.schema';

/** 09:15 IST of a day, as epoch seconds. */
const open915 = (day: string) => Date.parse(`${day}T03:45:00Z`) / 1000;
const DAYS = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23'];
const TEST_DAY = '2026-12-23';

/** One-minute candles: slowly falling days, then a day that rises hard until 12:00 and falls hard after it. */
function minutes(): Bar[] {
  const out: Bar[] = [];
  let price = 25_000;
  for (const day of DAYS) {
    const start = open915(day);
    for (let i = 0; i < 375; i += 1) {
      const step = day !== TEST_DAY ? -0.05 : i < 165 ? 1 : -2;
      const openPrice = price;
      price += step;
      out.push({ time: start + i * 60, open: openPrice, high: Math.max(openPrice, price) + 0.5, low: Math.min(openPrice, price) - 0.5, close: price });
    }
  }
  return out;
}

const run = (alertUntil: '13:00' | '15:15' | '15:30' = '15:15') => simulateFusion({
  underlying: 'NIFTY', minutes: minutes(), from: TEST_DAY, to: TEST_DAY, alertUntil, lotSize: 65, vixAt: () => 14,
});

describe('India Fusion backtest', () => {
  it('replays the live rules: BUY CE on the rise, BUY PE on the fall, one trade at a time', () => {
    const trades = run();
    expect(trades.length).toBeGreaterThanOrEqual(2);
    const [first] = trades;
    expect(first.optionType).toBe('CE');
    expect(first.tradingDay).toBe(TEST_DAY);
    expect(istClock(first.entryAt).seconds).toBeGreaterThanOrEqual((9 * 60 + 30) * 60);
    expect(first.exitReason).toBe('TARGET');
    expect(first.spotExit).toBe(first.spotTarget2);
    expect(first.target1At).toBeDefined();
    expect(first.r).toBeCloseTo(2, 5);
    expect(first.strike % 50).toBe(0);
    expect(first.premiumExit).toBeGreaterThan(first.premiumEntry);
    expect(first.premiumHigh).toBeGreaterThanOrEqual(first.premiumExit);
    expect(trades.some((trade) => trade.optionType === 'PE')).toBe(true);
    for (const [i, trade] of trades.entries()) {
      expect(['TARGET', 'STOP_LOSS', 'SQUARE_OFF', 'REVERSED']).toContain(trade.exitReason);
      expect(trade.netPnl).toBeCloseTo(trade.pnl - trade.charges, 2);
      expect(trade.exitAt).toBeGreaterThanOrEqual(trade.entryAt);
      expect(istClock(trade.exitAt).seconds).toBeLessThanOrEqual((15 * 60 + 15) * 60);
      if (i > 0) expect(trade.entryAt).toBeGreaterThanOrEqual(trades[i - 1].exitAt);
    }
  });

  it('sends no alert after the chosen alert end', () => {
    const early = run('13:00');
    expect(early.every((trade) => istClock(trade.entryAt).seconds < 13 * 3600)).toBe(true);
    expect(early.length).toBeLessThanOrEqual(run('15:30').length);
  });

  it('adds up totals, by index, by hour and by month', () => {
    const trades = run();
    const report = fusionBacktestReport(trades);
    expect(report.summary.trades).toBe(trades.length);
    expect(report.summary.netPnl).toBeCloseTo(trades.reduce((sum, trade) => sum + trade.netPnl, 0), 1);
    expect(report.byIndex).toHaveLength(1);
    expect(report.byHour.reduce((sum, group) => sum + group.stats.trades, 0)).toBe(trades.length);
    expect(report.months).toEqual([{ month: '2026-12', trades: trades.length, netPnl: report.summary.netPnl }]);
  });

  it('makes the PDF, PNG and CSV of a Fusion backtest', async () => {
    const trades = run();
    const backtest = {
      ownerId: 'o', from: TEST_DAY, to: TEST_DAY, underlyings: ['NIFTY'], alertUntil: '15:15', status: 'DONE', active: false, progress: 100,
      error: '', attempts: 1, lotSizes: { NIFTY: 65 }, trades, ...fusionBacktestReport(trades),
    } as unknown as IndiaFusionBacktest;
    const model = fusionBacktestModel(backtest, trades);
    const pdf = await backtestFile(model, 'pdf');
    expect(pdf.mimeType).toBe('application/pdf');
    expect(pdf.filename).toBe(`india-fusion-backtest-nifty-${TEST_DAY}_to_${TEST_DAY}.pdf`);
    expect(Buffer.from(pdf.data, 'base64').subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const png = await backtestFile(model, 'png');
    expect(Buffer.from(png.data, 'base64').subarray(1, 4).toString('latin1')).toBe('PNG');
    const csv = Buffer.from((await backtestFile(model, 'csv')).data, 'base64').toString('utf8');
    expect(csv.startsWith('\uFEFFDate,Alert (IST),Exit (IST),Index')).toBe(true);
    expect(csv.split('\r\n').filter((line) => line.startsWith(TEST_DAY))).toHaveLength(trades.length);
    expect(csv).toContain('TOTAL');
  }, 30_000);

  it('makes the files of a strategy backtest too', async () => {
    const at = open915('2026-12-22') + 3600;
    const trade: BacktestTrade = {
      side: 'BUY', entryAt: at, exitAt: at + 1800, spotEntry: 25_000, spotStop: 24_980, spotTarget1: 25_020, spotTarget: 25_040, spotAtEntry: 25_001,
      spotAtExit: 25_040, exitReason: 'TARGET', target1At: at + 600, optionType: 'CE', strike: 25_000, points: 29.5, quantity: 65,
      entryPrice: 120, target1Price: 130, exitPrice: 140, charges: 60, net: 915,
    };
    const items = [{ strategyId: 'OPENING_RANGE_RETEST', underlying: 'NIFTY', timeframe: 5, slBufferPoints: 5, lotSize: 65 }];
    const backtest = { ownerId: 'o', items, lots: 1, from: '2026-12-01', to: '2026-12-22', unit: 'RUPEES', status: 'DONE' } as unknown as Backtest;
    const model = indiaBacktestModel(backtest, items, [[trade, { ...trade, entryAt: at + 7200, exitAt: at + 7500, exitReason: 'STOP_LOSS', target1At: undefined, target1Price: undefined, net: -400, points: -20 }]]);
    expect(model.hero.value).toBe(515);
    expect(model.winRate).toBe(50);
    const csv = Buffer.from((await backtestFile(model, 'csv')).data, 'base64').toString('utf8');
    expect(csv).toContain('TP1, then TP2');
    expect(csv).toContain('2026-12-22');
    const pdf = await backtestFile(model, 'pdf');
    expect(Buffer.from(pdf.data, 'base64').subarray(0, 5).toString('latin1')).toBe('%PDF-');
  });
});

describe('India Fusion backtest with the SL trail', () => {
  /** The rising part goes a little beyond TP1 and falls back; every price is TP2 at most when `far`. */
  const prices = (after: number): Bar[] => {
    const plain = minutes();
    const [first] = run();
    return plain.map((bar) => {
      if (first.target1At === undefined || bar.time <= first.target1At || istClock(bar.time).day !== TEST_DAY) return bar;
      const price = first.spotEntry + after;
      return { time: bar.time, open: price, high: price + 0.5, low: price - 0.5, close: price };
    });
  };
  const test = (bars: Bar[], slTrail?: boolean) => simulateFusion({
    underlying: 'NIFTY', minutes: bars, from: TEST_DAY, to: TEST_DAY, alertUntil: '15:15', lotSize: 65, vixAt: () => 14, slTrail,
  });

  it('after TP1 a fall below the entry is sold at the entry; without it the trade goes on to the SL', () => {
    const bars = prices(-1);
    const [on] = test(bars, true);
    expect(on).toMatchObject({ exitReason: 'BREAKEVEN', spotPoints: 0, r: 0 });
    expect(on.spotExit).toBe(on.spotEntry);
    const [off] = test(bars);
    expect(off.entryAt).toBe(on.entryAt);
    expect(off.exitReason).not.toBe('BREAKEVEN');
    expect(off.exitAt).toBeGreaterThan(on.exitAt);
  });

  it('a trade that goes to TP2 is the same', () => {
    expect(test(minutes(), true)[0]).toEqual(run()[0]);
  });
});
