import { applyGlobalMaxStopLoss } from '../strategies/stop-loss-cap.util';
import { slTrailPoints, slTrailReached, slTrailStep, slTrailStepBar } from '../strategies/sl-trail';
import { PriceBar } from '../strategies/strategy.types';
import { defaultCandlestickStrategyConfig } from './candlestick-strategy.catalog';
import {
  CandlestickStrategyConfig,
  CandlestickStrategyId,
  PatternDetectionContext,
} from './candlestick-strategy.types';
import { DynamicTakeProfitService } from './core/dynamic-take-profit.service';
import { PipCalculationService } from './core/pip-calculation.service';
import { RiskRewardCalculationService } from './core/risk-reward.service';
import { SwingDetectionService } from './core/swing-detection.service';
import { TimeframeBasedSlService } from './core/timeframe-sl.service';
import { SignalGenerationEngine } from './engines/signal-generation.engine';
import { detectPattern } from './patterns/pattern-detector.registry';
import {
  BacktestProfitProtection,
  simulateProfitProtection,
} from '../strategies/profit-protection-backtest';

export interface CandlestickBacktestTrade {
  strategyId: CandlestickStrategyId;
  symbol: string;
  side: 'BUY' | 'SELL';
  entryTime: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  exitTime?: number;
  exitPrice?: number;
  outcome?: 'TP_HIT' | 'SL_HIT' | 'OPEN' | 'AMBIGUOUS' | 'BREAKEVEN';
  slBufferPips: number;
  selectedTpType: string;
  grossPoints: number;
}

export interface CandlestickBacktestReport {
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number | null;
  netProfit: number;
  grossProfit: number;
  grossLoss: number;
  maxDrawdown: number;
  averageRr: number;
  tpHitRate: number;
  slHitRate: number;
  averageSlPips: number;
  rrTargetSelected: number;
  swingTargetSelected: number;
}

const pipSvc = new PipCalculationService();
const slSvc = new TimeframeBasedSlService(pipSvc);
const rrSvc = new RiskRewardCalculationService(pipSvc);
const swingSvc = new SwingDetectionService();
const tpSvc = new DynamicTakeProfitService(pipSvc, rrSvc, swingSvc);
const engine = new SignalGenerationEngine(pipSvc, slSvc, tpSvc, rrSvc);

function applyCandlestickProfitProtection(
  trades: CandlestickBacktestTrade[],
  bars: PriceBar[],
  lots: number,
  settings: BacktestProfitProtection,
  toSec = Infinity,
): CandlestickBacktestTrade[] {
  return trades.map((trade) => {
    if (!trade.exitTime) return trade;
    const entryIdx = bars.findIndex((bar) => bar.time >= trade.entryTime);
    if (entryIdx < 0) return trade;
    const outcome = simulateProfitProtection(
      {
        time: trade.entryTime,
        side: trade.side,
        entry: trade.entryPrice,
        stopLoss: trade.stopLoss,
        tp1: trade.takeProfit,
        tp2: trade.takeProfit,
        tp3: trade.takeProfit,
        bars: bars.slice(entryIdx),
        entryAtBarOpen: true,
      },
      lots,
      settings,
      toSec,
    );
    if (outcome.exit === 'OPEN') {
      return { ...trade, outcome: 'OPEN', grossPoints: 0, exitPrice: undefined, exitTime: undefined };
    }
    const outcomeLabel: CandlestickBacktestTrade['outcome'] =
      outcome.exit === 'TARGET_3' ? 'TP_HIT'
        : outcome.exit === 'STOP_LOSS' ? 'SL_HIT'
          : outcome.exit === 'PROFIT_PROTECT' ? 'TP_HIT'
            : 'TP_HIT';
    return {
      ...trade,
      outcome: outcomeLabel,
      exitPrice: outcome.exitPrice,
      exitTime: outcome.exitTime,
      grossPoints: outcome.grossPoints,
    };
  });
}

export function runCandlestickStrategyBacktest(
  strategyId: CandlestickStrategyId,
  symbol: string,
  bars: PriceBar[],
  configInput?: Partial<CandlestickStrategyConfig>,
  spread = 0,
  options?: { lots?: number; profitProtection?: BacktestProfitProtection; toSec?: number; maxStopLossPoints?: number; slTrail?: boolean },
): { trades: CandlestickBacktestTrade[]; report: CandlestickBacktestReport } {
  const config: CandlestickStrategyConfig = {
    ...defaultCandlestickStrategyConfig(strategyId),
    ...configInput,
    strategyId,
    symbol,
  };
  const maxStop = options?.maxStopLossPoints;
  const lots = options?.lots ?? 0.01;
  const pipSize = pipSvc.getPipSize(symbol, config.broker, config.pipSizeOverride);
  const trades: CandlestickBacktestTrade[] = [];
  const usedKeys = new Set<string>();

  for (let i = 2; i < bars.length - 1; i += 1) {
    const ctx: PatternDetectionContext = {
      symbol,
      timeframe: config.timeframe,
      bars,
      closedIndex: i,
      pipSize,
      config,
    };
    const pattern = detectPattern(strategyId, ctx);
    if (!pattern) continue;

    const payload = engine.buildExecutableSignal(pattern, config, bars.slice(0, i + 1), pipSize);
    if (!payload) continue;
    if (usedKeys.has(payload.signalId)) continue;
    usedKeys.add(payload.signalId);

    let status = 'WAITING_FOR_ENTRY';
    let entryIdx = -1;
    let stepped = false;
    for (let j = i + 1; j < bars.length; j += 1) {
      const bar = bars[j];
      const ask = bar.high;
      const bid = bar.low;
      if (status === 'WAITING_FOR_ENTRY' || status === 'CONFIRMED') {
        const hit =
          payload.signalType === 'BUY'
            ? ask >= payload.entryPrice
            : bid <= payload.entryPrice;
        if (hit) {
          status = 'ENTRY_TRIGGERED';
          entryIdx = j;
          const entryPx = payload.signalType === 'BUY'
            ? payload.entryPrice + spread / 2
            : payload.entryPrice - spread / 2;
          trades.push({
            strategyId,
            symbol,
            side: payload.signalType,
            entryTime: bar.time,
            entryPrice: entryPx,
            stopLoss: maxStop
              ? applyGlobalMaxStopLoss(symbol, payload.signalType, entryPx, payload.stopLoss, maxStop)
              : payload.stopLoss,
            takeProfit: payload.finalTakeProfit!,
            slBufferPips: payload.slBufferPips,
            selectedTpType: payload.selectedTpType,
            grossPoints: 0,
          });
          continue;
        }
      }
      if (status === 'ENTRY_TRIGGERED' && entryIdx >= 0) {
        const t = trades[trades.length - 1];
        if (options?.slTrail) {
          // SL trail (sl-trail.ts): halfway to the target half is closed and the SL of the rest moves to the entry.
          const buy = t.side === 'BUY';
          const step = slTrailStep(symbol, t.entryPrice, t.takeProfit, t.takeProfit);
          const gain = (price: number) => (buy ? price - t.entryPrice : t.entryPrice - price);
          const end = (outcome: CandlestickBacktestTrade['outcome'], price: number) => Object.assign(t, {
            outcome, exitTime: bar.time, exitPrice: price, grossPoints: stepped ? slTrailPoints(gain(step), gain(price), lots) : gain(price),
          });
          const stop = stepped ? t.entryPrice : t.stopLoss;
          const against = buy ? bar.low <= stop : bar.high >= stop;
          const best = buy ? bar.high : bar.low;
          if (against) {
            end(stepped ? 'BREAKEVEN' : slTrailReached(t.side, best, t.takeProfit) ? 'AMBIGUOUS' : 'SL_HIT', stop);
            break;
          }
          if (!stepped && slTrailReached(t.side, best, step)) {
            stepped = true;
            const now = slTrailStepBar(t.side, bar, t.entryPrice, t.takeProfit);
            if (now === 'ENTRY') {
              end('BREAKEVEN', t.entryPrice);
              break;
            }
          }
          if (slTrailReached(t.side, best, t.takeProfit)) {
            end('TP_HIT', t.takeProfit);
            break;
          }
          continue;
        }
        const slTouched =
          payload.signalType === 'BUY' ? bar.low <= t.stopLoss : bar.high >= t.stopLoss;
        const tpTouched =
          payload.signalType === 'BUY' ? bar.high >= t.takeProfit : bar.low <= t.takeProfit;
        if (slTouched && tpTouched) {
          t.outcome = 'AMBIGUOUS';
          t.exitTime = bar.time;
          t.exitPrice = t.stopLoss;
          t.grossPoints = payload.signalType === 'BUY' ? t.exitPrice - t.entryPrice : t.entryPrice - t.exitPrice;
          break;
        }
        if (slTouched) {
          t.outcome = 'SL_HIT';
          t.exitTime = bar.time;
          t.exitPrice = t.stopLoss;
          t.grossPoints = payload.signalType === 'BUY' ? t.exitPrice - t.entryPrice : t.entryPrice - t.exitPrice;
          break;
        }
        if (tpTouched) {
          t.outcome = 'TP_HIT';
          t.exitTime = bar.time;
          t.exitPrice = t.takeProfit;
          t.grossPoints = payload.signalType === 'BUY' ? t.exitPrice - t.entryPrice : t.entryPrice - t.exitPrice;
          break;
        }
      }
    }
  }

  const adjusted = options?.profitProtection && !options.slTrail
    ? applyCandlestickProfitProtection(trades, bars, lots, options.profitProtection, options.toSec)
    : trades;
  return { trades: adjusted, report: summarizeBacktest(adjusted) };
}

export function summarizeBacktest(trades: CandlestickBacktestTrade[]): CandlestickBacktestReport {
  const closed = trades.filter((t) => t.outcome === 'TP_HIT' || t.outcome === 'SL_HIT' || t.outcome === 'AMBIGUOUS' || t.outcome === 'BREAKEVEN');
  const wins = closed.filter((t) => (t.grossPoints ?? 0) > 0);
  const losses = closed.filter((t) => (t.grossPoints ?? 0) < 0);
  const grossProfit = wins.reduce((a, t) => a + t.grossPoints, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.grossPoints, 0));
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  for (const t of closed) {
    equity += t.grossPoints;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }
  const tpHits = closed.filter((t) => t.outcome === 'TP_HIT').length;
  const slHits = closed.filter((t) => t.outcome === 'SL_HIT' || t.outcome === 'AMBIGUOUS').length;
  const avgSl =
    closed.length > 0
      ? closed.reduce((a, t) => a + t.slBufferPips, 0) / closed.length
      : 0;
  return {
    totalTrades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length ? wins.length / closed.length : 0,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? null : null,
    netProfit: grossProfit - grossLoss,
    grossProfit,
    grossLoss,
    maxDrawdown: maxDd,
    averageRr: 0,
    tpHitRate: closed.length ? tpHits / closed.length : 0,
    slHitRate: closed.length ? slHits / closed.length : 0,
    averageSlPips: avgSl,
    rrTargetSelected: closed.filter((t) => t.selectedTpType === 'RR_1_2').length,
    swingTargetSelected: closed.filter(
      (t) => t.selectedTpType === 'PREVIOUS_SWING_HIGH' || t.selectedTpType === 'PREVIOUS_SWING_LOW',
    ).length,
  };
}