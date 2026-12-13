import { Injectable } from '@nestjs/common';
import { CandlestickTimeframe } from '../candlestick-strategy.types';
import { PipCalculationService } from './pip-calculation.service';

@Injectable()
export class TimeframeBasedSlService {
  constructor(private readonly pip: PipCalculationService) {}

  /** Below 30 minutes → 10 pips; 30m and above → 20 pips. */
  slBufferPipsForTimeframe(timeframe: CandlestickTimeframe): number {
    const below30 = timeframe === '1M' || timeframe === '5M' || timeframe === '15M';
    return below30 ? 10 : 20;
  }

  buyStopLoss(
    symbol: string,
    patternLow: number,
    timeframe: CandlestickTimeframe,
    pipSize: number,
    extraBufferPrice = 0,
  ): { stopLoss: number; slBufferPips: number } {
    const slBufferPips = this.slBufferPipsForTimeframe(timeframe);
    const buffer = this.pip.calculatePipDistance(symbol, slBufferPips, pipSize) + extraBufferPrice;
    const stopLoss = this.pip.formatPrice(symbol, patternLow - buffer);
    return { stopLoss, slBufferPips };
  }

  sellStopLoss(
    symbol: string,
    patternHigh: number,
    timeframe: CandlestickTimeframe,
    pipSize: number,
    extraBufferPrice = 0,
  ): { stopLoss: number; slBufferPips: number } {
    const slBufferPips = this.slBufferPipsForTimeframe(timeframe);
    const buffer = this.pip.calculatePipDistance(symbol, slBufferPips, pipSize) + extraBufferPrice;
    const stopLoss = this.pip.formatPrice(symbol, patternHigh + buffer);
    return { stopLoss, slBufferPips };
  }
}