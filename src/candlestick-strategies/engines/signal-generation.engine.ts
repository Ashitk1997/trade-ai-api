import { PriceBar } from '../../strategies/strategy.types';
import { candlestickStrategyMeta } from '../candlestick-strategy.catalog';
import {
  CandlestickSignalPayload,
  CandlestickSignalStatus,
  CandlestickStrategyConfig,
  DetectedPattern,
  PatternDetectionContext,
} from '../candlestick-strategy.types';
import { DynamicTakeProfitService } from '../core/dynamic-take-profit.service';
import { PipCalculationService } from '../core/pip-calculation.service';
import { RiskRewardCalculationService } from '../core/risk-reward.service';
import { TimeframeBasedSlService } from '../core/timeframe-sl.service';
import { detectPattern } from '../patterns/pattern-detector.registry';

export function buildSignalId(
  strategyId: string,
  symbol: string,
  timeframe: string,
  patternBarIndices: number[],
  patternTime: number,
): string {
  const barsKey = patternBarIndices.join('-');
  return `cs:${strategyId}:${symbol}:${timeframe}:${barsKey}:${patternTime}`;
}

export class SignalGenerationEngine {
  constructor(
    private readonly pip: PipCalculationService,
    private readonly sl: TimeframeBasedSlService,
    private readonly tp: DynamicTakeProfitService,
    private readonly rr: RiskRewardCalculationService,
  ) {}

  scanPattern(config: CandlestickStrategyConfig, bars: PriceBar[], pipSize: number): DetectedPattern | null {
    if (bars.length < 3) return null;
    const closedIndex = bars.length - 2;
    const ctx: PatternDetectionContext = {
      symbol: config.symbol,
      timeframe: config.timeframe,
      bars,
      closedIndex,
      pipSize,
      config,
    };
    return detectPattern(config.strategyId, ctx);
  }

  buildExecutableSignal(
    pattern: DetectedPattern,
    config: CandlestickStrategyConfig,
    bars: PriceBar[],
    pipSize: number,
    entryPrice?: number,
  ): CandlestickSignalPayload | null {
    const meta = candlestickStrategyMeta(pattern.strategyId);
    const pivotIndex = pattern.patternBarIndices[pattern.patternBarIndices.length - 1];
    const entry = this.pip.formatPrice(
      config.symbol,
      entryPrice ?? pattern.entryTriggerPrice,
    );

    let stopLoss: number;
    let slBufferPips: number;
    if (meta.direction === 'BUY') {
      const sl = this.sl.buyStopLoss(config.symbol, pattern.patternLow, config.timeframe, pipSize);
      stopLoss = sl.stopLoss;
      slBufferPips = sl.slBufferPips;
    } else {
      const sl = this.sl.sellStopLoss(config.symbol, pattern.patternHigh, config.timeframe, pipSize);
      stopLoss = sl.stopLoss;
      slBufferPips = sl.slBufferPips;
    }

    const riskDistance = this.rr.riskDistance(config.symbol, entry, stopLoss);
    if (!(riskDistance > 0)) return null;

    const tpSel = this.tp.selectFinalTp({
      symbol: config.symbol,
      side: meta.direction,
      entry,
      stopLoss,
      bars,
      pivotIndex,
      config,
    });

    if (tpSel.finalTakeProfit === null || tpSel.selectedTpType === 'NONE') return null;

    const signalId = buildSignalId(
      pattern.strategyId,
      config.symbol,
      config.timeframe,
      pattern.patternBarIndices,
      pattern.patternDetectedAt,
    );

    const status: CandlestickSignalStatus = pattern.needsNextCandleConfirmation
      ? 'CONFIRMED'
      : 'CONFIRMED';

    return {
      signalId,
      strategyId: pattern.strategyId,
      strategyName: meta.name,
      symbol: config.symbol,
      timeframe: config.timeframe,
      signalType: meta.direction,
      patternDetected: true,
      confirmationStatus: 'CONFIRMED',
      entryType: config.entryMode,
      entryPrice: entry,
      patternHigh: this.pip.formatPrice(config.symbol, pattern.patternHigh),
      patternLow: this.pip.formatPrice(config.symbol, pattern.patternLow),
      stopLoss,
      slBufferPips,
      pipSize,
      riskDistance,
      rrTarget: tpSel.rrTarget,
      swingTarget: tpSel.swingTarget,
      finalTakeProfit: tpSel.finalTakeProfit,
      selectedTpType: tpSel.selectedTpType,
      actualRiskReward: tpSel.actualRiskReward,
      status,
      signalTime: pattern.patternDetectedAt,
      candleCloseTime: pattern.patternDetectedAt,
      patternBarIndices: pattern.patternBarIndices,
    };
  }

  updateLifecycle(
    signal: Pick<CandlestickSignalPayload, 'signalType' | 'entryPrice' | 'stopLoss' | 'finalTakeProfit' | 'status' | 'entryType'>,
    bid: number,
    ask: number,
  ): CandlestickSignalStatus {
    const { signalType, entryPrice, stopLoss, finalTakeProfit, status, entryType } = signal;
    if (status === 'TP_HIT' || status === 'SL_HIT' || status === 'EXPIRED' || status === 'CANCELLED' || status === 'INVALIDATED') {
      return status;
    }

    if (status === 'CONFIRMED' || status === 'WAITING_FOR_ENTRY') {
      if (signalType === 'BUY') {
        const triggered = entryType === 'RETEST'
          ? ask <= entryPrice && bid >= entryPrice
          : ask >= entryPrice;
        if (triggered) return 'ENTRY_TRIGGERED';
      } else {
        const triggered = entryType === 'RETEST'
          ? bid >= entryPrice && ask <= entryPrice
          : bid <= entryPrice;
        if (triggered) return 'ENTRY_TRIGGERED';
      }
      return status === 'CONFIRMED' ? 'WAITING_FOR_ENTRY' : status;
    }

    if (status === 'ENTRY_TRIGGERED') {
      if (signalType === 'BUY') {
        if (bid <= stopLoss) return 'SL_HIT';
        if (finalTakeProfit !== null && bid >= finalTakeProfit) return 'TP_HIT';
      } else {
        if (ask >= stopLoss) return 'SL_HIT';
        if (finalTakeProfit !== null && ask <= finalTakeProfit) return 'TP_HIT';
      }
    }

    return status;
  }
}