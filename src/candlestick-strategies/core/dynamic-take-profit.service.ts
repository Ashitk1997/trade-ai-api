import { Injectable } from '@nestjs/common';
import { PriceBar } from '../../strategies/strategy.types';
import {
  CandlestickSignalType,
  CandlestickStrategyConfig,
  SelectedTpType,
} from '../candlestick-strategy.types';
import { PipCalculationService } from './pip-calculation.service';
import { RiskRewardCalculationService } from './risk-reward.service';
import { SwingDetectionService } from './swing-detection.service';

export interface TakeProfitSelection {
  rrTarget: number;
  swingTarget: number | null;
  finalTakeProfit: number | null;
  selectedTpType: SelectedTpType;
  actualRiskReward: number | null;
}

@Injectable()
export class DynamicTakeProfitService {
  constructor(
    private readonly pip: PipCalculationService,
    private readonly rr: RiskRewardCalculationService,
    private readonly swings: SwingDetectionService,
  ) {}

  selectFinalTp(input: {
    symbol: string;
    side: CandlestickSignalType;
    entry: number;
    stopLoss: number;
    bars: PriceBar[];
    pivotIndex: number;
    config: Pick<CandlestickStrategyConfig, 'swingLeftBars' | 'swingRightBars' | 'minimumRiskReward'>;
  }): TakeProfitSelection {
    const { symbol, side, entry, stopLoss, bars, pivotIndex, config } = input;
    const rrTarget = this.rr.rrTarget(symbol, side, entry, stopLoss, 2);
    const rawSwing =
      side === 'BUY'
        ? this.swings.nearestSwingHighAbove(bars, entry, pivotIndex + 1, config.swingLeftBars, config.swingRightBars)
        : this.swings.nearestSwingLowBelow(bars, entry, pivotIndex + 1, config.swingLeftBars, config.swingRightBars);
    // Compared at price precision: a swing a fraction of a point past the entry rounds onto it and is no target.
    const swingTarget = rawSwing === null ? null : this.pip.formatPrice(symbol, rawSwing);

    let finalTakeProfit: number | null = null;
    let selectedTpType: SelectedTpType = 'NONE';

    const rrValid = side === 'BUY' ? rrTarget > entry : rrTarget < entry;
    const swingValid =
      swingTarget !== null
      && (side === 'BUY' ? swingTarget > entry : swingTarget < entry);

    if (rrValid && swingValid) {
      if (side === 'BUY') {
        finalTakeProfit = Math.min(rrTarget, swingTarget!);
        selectedTpType = finalTakeProfit === swingTarget ? 'PREVIOUS_SWING_HIGH' : 'RR_1_2';
      } else {
        finalTakeProfit = Math.max(rrTarget, swingTarget!);
        selectedTpType = finalTakeProfit === swingTarget ? 'PREVIOUS_SWING_LOW' : 'RR_1_2';
      }
    } else if (swingValid) {
      finalTakeProfit = swingTarget!;
      selectedTpType = side === 'BUY' ? 'PREVIOUS_SWING_HIGH' : 'PREVIOUS_SWING_LOW';
    } else if (rrValid) {
      finalTakeProfit = rrTarget;
      selectedTpType = 'RR_1_2';
    }

    finalTakeProfit = finalTakeProfit !== null ? this.pip.formatPrice(symbol, finalTakeProfit) : null;
    const actualRiskReward =
      finalTakeProfit !== null
        ? this.rr.actualRiskReward(symbol, side, entry, stopLoss, finalTakeProfit)
        : null;

    // No reward at all (null) is rejected too: a target on the entry closes every trade at 0.
    if (
      finalTakeProfit !== null
      && (actualRiskReward === null || actualRiskReward < config.minimumRiskReward)
    ) {
      return {
        rrTarget,
        swingTarget,
        finalTakeProfit: null,
        selectedTpType: 'NONE',
        actualRiskReward: null,
      };
    }

    return {
      rrTarget: this.pip.formatPrice(symbol, rrTarget),
      swingTarget: swingTarget !== null ? this.pip.formatPrice(symbol, swingTarget) : null,
      finalTakeProfit,
      selectedTpType,
      actualRiskReward,
    };
  }
}