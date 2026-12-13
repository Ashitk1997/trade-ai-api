import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { BacktestReportDto, StrategyLabDto } from './dto/strategy.dto';
import { BacktestProfitProtection, simulateProfitProtection } from './profit-protection-backtest';
import { xauusdMrpcSwingSetupsToRaw } from './xauusd-mrpc-swing/xauusd-mrpc-swing.strategy';
import { xauusdMrpcScalpSetupsToRaw } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.strategy';
import type { XauusdMrpcScalpSetup } from './xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';

const auto: BacktestProfitProtection = {
  mode: 'AUTO', minRiskPct: 50, minPeakPoints: 0, retracePct: 50, bookPct: 50,
  fullCloseRetracePct: 0, reEntryEnabled: false, reEntrySlPoints: 5,
  reEntryUseLastBookVolume: true, maxCycles: 0,
};

describe('profit protection backtest', () => {
  it('accepts nested settings on both API requests and rejects invalid settings', () => {
    const report = plainToInstance(BacktestReportDto, {
      strategyId: 'GOLD_SCALP', symbol: 'XAUUSD', fromDate: '2026-10-01', toDate: '2026-10-30',
      exitMode: 'ALL', profitProtection: auto,
    });
    const quick = plainToInstance(StrategyLabDto, {
      accountId: '507f1f77bcf86cd799439011', strategyId: 'GOLD_SCALP', symbol: 'XAUUSD',
      lots: 0.02, profitProtection: auto,
    });
    expect(validateSync(report, { whitelist: true, forbidNonWhitelisted: true })).toEqual([]);
    expect(validateSync(quick, { whitelist: true, forbidNonWhitelisted: true })).toEqual([]);
    const invalid = plainToInstance(StrategyLabDto, {
      accountId: '507f1f77bcf86cd799439011', strategyId: 'GOLD_SCALP', symbol: 'XAUUSD',
      profitProtection: { ...auto, retracePct: 0 },
    });
    expect(validateSync(invalid)).not.toEqual([]);
  });
  it.each(['BUY', 'SELL'] as const)('weights partial profit and subsequent loss for %s', (side) => {
    const dir = side === 'BUY' ? 1 : -1;
    const candle = (time: number, open: number, high: number, low: number, close: number) => ({
      time, open: 100 + dir * open, high: 100 + (dir === 1 ? high : -low),
      low: 100 + (dir === 1 ? low : -high), close: 100 + dir * close,
    });
    const outcome = simulateProfitProtection({
      time: 1, side, entry: 100, stopLoss: 100 - dir * 10,
      tp1: 100 + dir * 15, tp2: 100 + dir * 20, tp3: 100 + dir * 30,
      bars: [candle(2, 0, 10, -1, 4), candle(3, 4, 5, -11, -10)],
    }, 0.02, auto);
    expect(outcome.exit).toBe('STOP_LOSS');
    expect(outcome.grossPoints).toBeCloseTo(-2.5);
    expect(outcome.costVolume).toBeCloseTo(1);
  });

  it('uses the adverse wick before the favorable wick', () => {
    const outcome = simulateProfitProtection({
      time: 1, side: 'BUY', entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      bars: [{ time: 2, open: 100, low: 89, high: 120, close: 110 }],
    }, 0.02, auto);
    expect(outcome.exit).toBe('STOP_LOSS');
    expect(outcome.grossPoints).toBe(-10);
    expect(outcome.tp1Hit).toBe(false);
  });

  it('closes the whole 0.01 lot when a partial close is too small', () => {
    const outcome = simulateProfitProtection({
      time: 1, side: 'BUY', entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      bars: [{ time: 2, open: 100, low: 99, high: 110, close: 104 }],
    }, 0.01, auto);
    expect(outcome.exit).toBe('PROFIT_PROTECT');
    expect(outcome.grossPoints).toBeCloseTo(5);
  });

  it('includes an entry candle known to open the position', () => {
    const outcome = simulateProfitProtection({
      time: 1, entryAtBarOpen: true, side: 'BUY', entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      bars: [{ time: 1, open: 100, low: 89, high: 120, close: 110 }],
    }, 0.02, auto);
    expect(outcome.exit).toBe('STOP_LOSS');
    expect(outcome.grossPoints).toBe(-10);
  });

  it('prices a gap through stop loss at the opening price', () => {
    const outcome = simulateProfitProtection({
      time: 1, side: 'BUY', entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      bars: [{ time: 2, open: 85, low: 84, high: 88, close: 86 }],
    }, 0.01, auto);
    expect(outcome.grossPoints).toBe(-15);
    expect(outcome.stopGap).toBe(true);
  });

  it.each([
    ['swing', xauusdMrpcSwingSetupsToRaw],
    ['scalp', xauusdMrpcScalpSetupsToRaw],
  ])('checks the %s entry candle before the following open', (_name, toRaw) => {
    const setup: XauusdMrpcScalpSetup = {
      side: 'BUY', signalTime: 0, entryTime: 1, entryPrice: 100, stopLoss: 90.15,
      takeProfit1: 115, takeProfit2: 125, takeProfit3: 135,
      confidence: 1, riskReward: 1, marketTrend: '', marketStructure: '', liquidity: '',
      fvg: '', reasons: [], warnings: [], setupKey: 'entry-candle',
    };
    const bars = [
      { time: 1, open: 100, high: 103, low: 72, close: 72 },
      { time: 2, open: 72, high: 74, low: 68, close: 71 },
    ];
    const row = toRaw('XAUUSD', [setup], bars)[0];
    const outcome = simulateProfitProtection(row, 0.01, auto);
    expect(outcome.exit).toBe('STOP_LOSS');
    expect(outcome.exitPrice).toBe(90.15);
    expect(outcome.grossPoints).toBeCloseTo(-9.85);
    expect(outcome.stopGap).toBe(false);
  });

  it('checks a sell setup on the MRPC swing entry candle', () => {
    const setup: XauusdMrpcScalpSetup = {
      side: 'SELL', signalTime: 0, entryTime: 1, entryPrice: 100, stopLoss: 110,
      takeProfit1: 85, takeProfit2: 75, takeProfit3: 65,
      confidence: 1, riskReward: 1, marketTrend: '', marketStructure: '', liquidity: '',
      fvg: '', reasons: [], warnings: [], setupKey: 'entry-candle',
    };
    const bars = [
      { time: 1, open: 100, high: 125, low: 98, close: 120 },
      { time: 2, open: 120, high: 122, low: 119, close: 121 },
    ];
    const outcome = simulateProfitProtection(xauusdMrpcSwingSetupsToRaw('XAUUSD', [setup], bars)[0], 0.01, auto);
    expect(outcome.exitPrice).toBe(110);
    expect(outcome.grossPoints).toBe(-10);
    expect(outcome.stopGap).toBe(false);
  });

  it('books and re-enters at the previous peak for Telegram mode', () => {
    const outcome = simulateProfitProtection({
      time: 1, side: 'BUY', entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      bars: [
        { time: 2, open: 100, low: 99, high: 110, close: 104 },
        { time: 3, open: 104, low: 103, high: 112, close: 106 },
        { time: 4, open: 106, low: 104, high: 107, close: 105 },
      ],
    }, 0.01, { ...auto, mode: 'TELEGRAM', bookPct: 100, minPeakPoints: 5, reEntryEnabled: true });
    expect(outcome.exit).toBe('STOP_LOSS');
    expect(outcome.grossPoints).toBeCloseTo(0);
    expect(outcome.costVolume).toBe(2);
  });

  it('does not simulate beyond the requested end date', () => {
    const outcome = simulateProfitProtection({
      time: 1, side: 'BUY', entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      bars: [{ time: 2, open: 100, low: 99, high: 101, close: 100 },
        { time: 3, open: 100, low: 89, high: 101, close: 90 }],
    }, 0.01, auto, 2);
    expect(outcome.exit).toBe('OPEN');
  });

  it('does not use a candle that ends after the report cutoff', () => {
    const outcome = simulateProfitProtection({
      time: 0, side: 'BUY', entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      bars: [
        { time: 10, open: 100, low: 99, high: 101, close: 100 },
        { time: 20, open: 100, low: 89, high: 101, close: 90 },
      ],
    }, 0.01, auto, 25);
    expect(outcome.exit).toBe('OPEN');
  });

  it('stops Telegram re-entry when the cycle limit is reached', () => {
    const outcome = simulateProfitProtection({
      time: 1, side: 'BUY', entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      bars: [
        { time: 2, open: 100, low: 99, high: 110, close: 104 },
        { time: 3, open: 104, low: 103, high: 112, close: 105 },
      ],
    }, 0.01, { ...auto, mode: 'TELEGRAM', bookPct: 100, reEntryEnabled: true, maxCycles: 1 });
    expect(outcome.exit).toBe('PROFIT_PROTECT');
    expect(outcome.grossPoints).toBeCloseTo(5);
    expect(outcome.costVolume).toBe(1);
  });

  it('uses the live volume rounding rule for a 100% Telegram book', () => {
    const outcome = simulateProfitProtection({
      time: 1, side: 'BUY', entry: 100, stopLoss: 90, tp1: 115, tp2: 120, tp3: 130,
      bars: [
        { time: 2, open: 100, low: 99, high: 110, close: 104 },
        { time: 3, open: 104, low: 89, high: 105, close: 90 },
      ],
    }, 1, { ...auto, mode: 'TELEGRAM', bookPct: 100 });
    expect(outcome.exit).toBe('STOP_LOSS');
    expect(outcome.grossPoints).toBeCloseTo(4.85);
  });
});
