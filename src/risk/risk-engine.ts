import { TradingMode } from '../brokers/broker-account-controls';
import { MetaRpcSymbolSpec } from '../brokers/metarpc.types';

export interface RiskBook {
  equity: number;
  accountCurrency: string;
  openPositions: number;
  tradesToday: number;
  dailyLoss: number;
  symbolExposureLots: number;
}

export interface RiskLimits {
  enabled: boolean;
  tradingAllowed: boolean;
  tradingMode: TradingMode;
  liveTradingEnabled: boolean;
  riskPercent: number;
  maxOpenPositions: number;
  maxDailyTrades: number;
  maxDailyLoss: number;
  maxSymbolExposureLots: number;
  maxSpreadPoints: number;
  requireStopLoss: boolean;
  requireTakeProfit: boolean;
  symbols: string[];
  timeframes: number[];
}

export interface RiskOrderIntent {
  symbol: string;
  direction: 'BUY' | 'SELL';
  entryPrice: number;
  stopLoss?: number;
  takeProfit?: number;
  timeframe?: number;
}

export interface PaperRiskDecision {
  approved: boolean;
  mode: 'PAPER_TRADING';
  orderSent: false;
  volume?: number;
  riskAmount?: number;
  reasons: string[];
}

export function evaluatePaperRisk(input: {
  limits: RiskLimits;
  book: RiskBook;
  spec: MetaRpcSymbolSpec;
  intent: RiskOrderIntent;
}): PaperRiskDecision {
  const reasons: string[] = [];
  const { limits, book, spec, intent } = input;
  const symbol = intent.symbol.trim().toUpperCase();

  if (!limits.enabled) reasons.push('The assignment is disabled.');
  if (!limits.tradingAllowed) reasons.push('Trading is not allowed on this account.');
  if (limits.tradingMode !== 'PAPER_TRADING' || limits.liveTradingEnabled) {
    reasons.push('Live trading is disabled. This check only approves paper mode.');
  }
  if (!limits.symbols.map((item) => item.toUpperCase()).includes(symbol)) {
    reasons.push('The symbol is not assigned to this strategy.');
  }
  if (intent.timeframe !== undefined && !limits.timeframes.includes(intent.timeframe)) {
    reasons.push('The timeframe is not assigned to this strategy.');
  }
  if (!(book.equity > 0)) reasons.push('Account equity is required.');
  if (!book.accountCurrency.trim()) reasons.push('Account currency is required.');
  if (!(spec.point > 0) || !(spec.tickSize > 0) || !(spec.tickValue > 0) || !(spec.contractSize > 0)) {
    reasons.push('Broker symbol specification is incomplete.');
  }
  if (!(spec.volumeMin > 0) || !(spec.volumeStep > 0) || !(spec.volumeMax >= spec.volumeMin)) {
    reasons.push('Broker lot limits are incomplete.');
  }

  const bid = spec.bid;
  const ask = spec.ask;
  if (bid === undefined || ask === undefined || !(ask > bid) || !(spec.point > 0)) {
    reasons.push('A broker quote is required for spread validation.');
  } else {
    const spreadPoints = (ask - bid) / spec.point;
    if (spreadPoints > limits.maxSpreadPoints) {
      reasons.push('The spread is wider than the assignment allows.');
    }
  }

  const entry = intent.direction === 'BUY' ? ask : bid;
  const pricedEntry = entry !== undefined && entry > 0 ? entry : intent.entryPrice;
  if (!(pricedEntry > 0)) reasons.push('An entry price is required.');

  if (limits.requireStopLoss && !(intent.stopLoss !== undefined && intent.stopLoss > 0)) {
    reasons.push('A stop loss is required.');
  }
  if (limits.requireTakeProfit && !(intent.takeProfit !== undefined && intent.takeProfit > 0)) {
    reasons.push('A take profit is required.');
  }
  if (intent.stopLoss !== undefined && pricedEntry > 0 && !stopOnProtectiveSide(intent.direction, pricedEntry, intent.stopLoss)) {
    reasons.push('The stop loss is on the wrong side of the price.');
  }
  if (intent.takeProfit !== undefined && pricedEntry > 0 && !targetOnProfitSide(intent.direction, pricedEntry, intent.takeProfit)) {
    reasons.push('The take profit is on the wrong side of the price.');
  }
  if (
    intent.stopLoss !== undefined
    && pricedEntry > 0
    && spec.tickSize > 0
    && Math.abs(pricedEntry - intent.stopLoss) + 1e-9 < spec.tickSize
  ) {
    reasons.push('The stop loss is closer than one tick.');
  }

  if (book.openPositions >= limits.maxOpenPositions) reasons.push('The open position limit is reached.');
  if (book.tradesToday >= limits.maxDailyTrades) reasons.push('The daily trade limit is reached.');
  if (limits.maxDailyLoss > 0 && book.dailyLoss >= limits.maxDailyLoss) reasons.push('The daily loss limit is reached.');

  const sized = sizeVolume({
    equity: book.equity,
    riskPercent: limits.riskPercent,
    entry: pricedEntry,
    stopLoss: intent.stopLoss,
    tickSize: spec.tickSize,
    tickValue: spec.tickValue,
    volumeMin: spec.volumeMin,
    volumeMax: spec.volumeMax,
    volumeStep: spec.volumeStep,
  });
  if (!sized.ok) reasons.push(sized.reason);
  if (sized.ok && book.symbolExposureLots + sized.volume > limits.maxSymbolExposureLots + 1e-8) {
    reasons.push('The symbol exposure limit would be exceeded.');
  }

  const uniqueReasons = [...new Set(reasons)];
  if (uniqueReasons.length > 0 || !sized.ok) {
    return { approved: false, mode: 'PAPER_TRADING', orderSent: false, reasons: uniqueReasons };
  }
  return {
    approved: true,
    mode: 'PAPER_TRADING',
    orderSent: false,
    volume: sized.volume,
    riskAmount: roundMoney(book.equity * (limits.riskPercent / 100)),
    reasons: [],
  };
}

export function floorToVolumeStep(volume: number, step: number): number {
  if (!(volume > 0) || !(step > 0)) return 0;
  const steps = Math.floor((volume / step) + 1e-8);
  return roundLots(steps * step);
}

function sizeVolume(input: {
  equity: number;
  riskPercent: number;
  entry: number;
  stopLoss?: number;
  tickSize: number;
  tickValue: number;
  volumeMin: number;
  volumeMax: number;
  volumeStep: number;
}): { ok: true; volume: number } | { ok: false; reason: string } {
  if (!(input.equity > 0) || !(input.riskPercent > 0)) {
    return { ok: false, reason: 'Risk percent and equity are required to size the position.' };
  }
  if (!(input.stopLoss !== undefined && input.stopLoss > 0) || !(input.entry > 0)) {
    return { ok: false, reason: 'A stop loss is required to size the position.' };
  }
  if (!(input.tickSize > 0) || !(input.tickValue > 0) || !(input.volumeStep > 0)) {
    return { ok: false, reason: 'Broker symbol specification is incomplete.' };
  }
  const distance = Math.abs(input.entry - input.stopLoss);
  const lossPerLot = (distance / input.tickSize) * input.tickValue;
  if (!(lossPerLot > 0)) return { ok: false, reason: 'The stop distance cannot be priced from the broker tick value.' };
  const riskAmount = input.equity * (input.riskPercent / 100);
  const rawVolume = riskAmount / lossPerLot;
  const capped = Math.min(rawVolume, input.volumeMax);
  const volume = floorToVolumeStep(capped, input.volumeStep);
  if (volume + 1e-8 < input.volumeMin) {
    return { ok: false, reason: 'The sized lot is below the broker minimum.' };
  }
  return { ok: true, volume };
}

function stopOnProtectiveSide(direction: 'BUY' | 'SELL', entry: number, stopLoss: number): boolean {
  return direction === 'BUY' ? stopLoss < entry : stopLoss > entry;
}

function targetOnProfitSide(direction: 'BUY' | 'SELL', entry: number, takeProfit: number): boolean {
  return direction === 'BUY' ? takeProfit > entry : takeProfit < entry;
}

function roundLots(value: number): number {
  return Number(value.toFixed(8));
}

function roundMoney(value: number): number {
  return Number(value.toFixed(2));
}
