import { detectBullishEngulfing } from './patterns/bullish-engulfing.detector';
import { defaultCandlestickStrategyConfig } from './candlestick-strategy.catalog';
import { PriceBar } from '../strategies/strategy.types';
import {
  buyStopLossPrice,
  getPipSize,
  sellStopLossPrice,
  slBufferPipsForTimeframeMinutes,
  calculatePipDistance,
} from './core/pip-calculation.util';

describe('pip calculation util', () => {
  it('uses XAUUSD pip 0.10', () => {
    expect(getPipSize('XAUUSD')).toBe(0.1);
    expect(calculatePipDistance('XAUUSD', 10)).toBe(1);
  });
  it('uses EURUSD pip 0.0001', () => {
    expect(getPipSize('EURUSD')).toBe(0.0001);
  });
  it('uses JPY pairs pip 0.01', () => {
    expect(getPipSize('USDJPY')).toBe(0.01);
    expect(getPipSize('EURJPY')).toBe(0.01);
  });
  it('uses BTCUSD pip 1 and 4th-decimal pip for other symbols', () => {
    expect(getPipSize('BTCUSD')).toBe(1);
    expect(getPipSize('XAUUSD')).toBe(0.1);
    expect(getPipSize('EURUSD')).toBe(0.0001);
  });
});

describe('timeframe SL util', () => {
  it('applies 10 pip buffer below 30M', () => {
    expect(slBufferPipsForTimeframeMinutes('15M')).toBe(10);
    const { stopLoss, slBufferPips } = buyStopLossPrice('XAUUSD', 4200, '15M', 0.1);
    expect(slBufferPips).toBe(10);
    expect(stopLoss).toBe(4199);
  });
  it('applies 20 pip buffer at 30M+', () => {
    const { stopLoss } = buyStopLossPrice('XAUUSD', 4200, '1H', 0.1);
    expect(stopLoss).toBe(4198);
  });
  it('sell SL adds buffer above pattern high', () => {
    const { stopLoss } = sellStopLossPrice('XAUUSD', 4200, '15M', 0.1);
    expect(stopLoss).toBe(4201);
  });
});

describe('Bullish engulfing detector', () => {
  it('detects valid pattern', () => {
    const bars: PriceBar[] = [
      { time: 1, open: 100, high: 101, low: 98, close: 99 },
      { time: 2, open: 98.5, high: 102, low: 98, close: 101.5 },
    ];
    const cfg = defaultCandlestickStrategyConfig('BULLISH_ENGULFING');
    const hit = detectBullishEngulfing({
      symbol: 'XAUUSD',
      timeframe: '15M',
      bars,
      closedIndex: 1,
      pipSize: 0.1,
      config: cfg,
    });
    expect(hit).not.toBeNull();
    expect(hit!.signalType).toBe('BUY');
  });
});