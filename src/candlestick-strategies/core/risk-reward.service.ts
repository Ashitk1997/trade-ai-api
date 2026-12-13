import { Injectable } from '@nestjs/common';
import { CandlestickSignalType } from '../candlestick-strategy.types';
import { PipCalculationService } from './pip-calculation.service';

@Injectable()
export class RiskRewardCalculationService {
  constructor(private readonly pip: PipCalculationService) {}

  riskDistance(symbol: string, entry: number, stopLoss: number): number {
    return this.pip.formatPrice(symbol, Math.abs(entry - stopLoss));
  }

  rrTarget(symbol: string, side: CandlestickSignalType, entry: number, stopLoss: number, multiple = 2): number {
    const risk = side === 'BUY' ? entry - stopLoss : stopLoss - entry;
    if (!(risk > 0)) return NaN;
    if (side === 'BUY') return this.pip.formatPrice(symbol, entry + risk * multiple);
    return this.pip.formatPrice(symbol, entry - risk * multiple);
  }

  actualRiskReward(
    symbol: string,
    side: CandlestickSignalType,
    entry: number,
    stopLoss: number,
    finalTp: number,
  ): number | null {
    const risk = side === 'BUY' ? entry - stopLoss : stopLoss - entry;
    if (!(risk > 0)) return null;
    const reward = side === 'BUY' ? finalTp - entry : entry - finalTp;
    if (!(reward > 0)) return null;
    return Math.round((reward / risk) * 100) / 100;
  }
}