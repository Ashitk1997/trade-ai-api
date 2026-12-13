import { MetaRpcSymbolSpec } from '../brokers/metarpc.types';
import { evaluatePaperRisk, floorToVolumeStep, RiskBook, RiskLimits, RiskOrderIntent } from './risk-engine';

function spec(overrides: Partial<MetaRpcSymbolSpec> = {}): MetaRpcSymbolSpec {
  return {
    symbol: 'XAUUSD',
    point: 0.01,
    tickSize: 0.01,
    tickValue: 1,
    contractSize: 100,
    volumeMin: 0.01,
    volumeMax: 50,
    volumeStep: 0.01,
    bid: 2649.8,
    ask: 2650,
    ...overrides,
  };
}

function limits(overrides: Partial<RiskLimits> = {}): RiskLimits {
  return {
    enabled: true,
    tradingAllowed: true,
    tradingMode: 'PAPER_TRADING',
    liveTradingEnabled: false,
    riskPercent: 1,
    maxOpenPositions: 3,
    maxDailyTrades: 10,
    maxDailyLoss: 100,
    maxSymbolExposureLots: 1,
    maxSpreadPoints: 30,
    requireStopLoss: true,
    requireTakeProfit: true,
    symbols: ['XAUUSD'],
    timeframes: [5],
    ...overrides,
  };
}

function book(overrides: Partial<RiskBook> = {}): RiskBook {
  return {
    equity: 10_000,
    accountCurrency: 'USD',
    openPositions: 0,
    tradesToday: 0,
    dailyLoss: 0,
    symbolExposureLots: 0,
    ...overrides,
  };
}

function intent(overrides: Partial<RiskOrderIntent> = {}): RiskOrderIntent {
  return {
    symbol: 'XAUUSD',
    direction: 'BUY',
    entryPrice: 2650,
    stopLoss: 2640,
    takeProfit: 2660,
    timeframe: 5,
    ...overrides,
  };
}

describe('paper risk engine', () => {
  it('sizes a paper order from broker tick value when every check passes', () => {
    const decision = evaluatePaperRisk({ limits: limits(), book: book(), spec: spec(), intent: intent() });

    expect(decision).toMatchObject({
      approved: true,
      mode: 'PAPER_TRADING',
      orderSent: false,
      volume: 0.1,
      riskAmount: 100,
      reasons: [],
    });
  });

  it('rounds the lot down to the broker volume step', () => {
    expect(floorToVolumeStep(0.137, 0.01)).toBe(0.13);
  });

  it('refuses the order when the spread is too wide', () => {
    const decision = evaluatePaperRisk({
      limits: limits({ maxSpreadPoints: 10 }),
      book: book(),
      spec: spec(),
      intent: intent(),
    });

    expect(decision.approved).toBe(false);
    expect(decision.volume).toBeUndefined();
    expect(decision.orderSent).toBe(false);
    expect(decision.reasons).toContain('The spread is wider than the assignment allows.');
  });

  it('refuses when any account limit is already reached', () => {
    const positions = evaluatePaperRisk({
      limits: limits(),
      book: book({ openPositions: 3 }),
      spec: spec(),
      intent: intent(),
    });
    const trades = evaluatePaperRisk({
      limits: limits(),
      book: book({ tradesToday: 10 }),
      spec: spec(),
      intent: intent(),
    });
    const loss = evaluatePaperRisk({
      limits: limits(),
      book: book({ dailyLoss: 100 }),
      spec: spec(),
      intent: intent(),
    });
    const exposure = evaluatePaperRisk({
      limits: limits({ maxSymbolExposureLots: 0.1 }),
      book: book({ symbolExposureLots: 0.05 }),
      spec: spec(),
      intent: intent(),
    });

    for (const decision of [positions, trades, loss, exposure]) {
      expect(decision.approved).toBe(false);
      expect(decision.volume).toBeUndefined();
    }
    expect(positions.reasons).toContain('The open position limit is reached.');
    expect(trades.reasons).toContain('The daily trade limit is reached.');
    expect(loss.reasons).toContain('The daily loss limit is reached.');
    expect(exposure.reasons).toContain('The symbol exposure limit would be exceeded.');
  });

  it('refuses a stop or target on the wrong side and a lot below the broker minimum', () => {
    const wrongStop = evaluatePaperRisk({
      limits: limits(),
      book: book(),
      spec: spec(),
      intent: intent({ stopLoss: 2660, takeProfit: 2640 }),
    });
    const tooSmall = evaluatePaperRisk({
      limits: limits({ riskPercent: 0.01 }),
      book: book({ equity: 100 }),
      spec: spec(),
      intent: intent(),
    });

    expect(wrongStop.approved).toBe(false);
    expect(wrongStop.reasons).toEqual(expect.arrayContaining([
      'The stop loss is on the wrong side of the price.',
      'The take profit is on the wrong side of the price.',
    ]));
    expect(tooSmall.approved).toBe(false);
    expect(tooSmall.reasons).toContain('The sized lot is below the broker minimum.');
    expect(tooSmall.volume).toBeUndefined();
  });

  it('refuses live mode, a disabled assignment, and a symbol that is not assigned', () => {
    const live = evaluatePaperRisk({
      limits: limits({ tradingMode: 'LIVE', liveTradingEnabled: true }),
      book: book(),
      spec: spec(),
      intent: intent(),
    });
    const disabled = evaluatePaperRisk({
      limits: limits({ enabled: false, tradingAllowed: false }),
      book: book(),
      spec: spec(),
      intent: intent(),
    });
    const otherSymbol = evaluatePaperRisk({
      limits: limits(),
      book: book(),
      spec: spec({ symbol: 'EURUSD' }),
      intent: intent({ symbol: 'EURUSD' }),
    });

    expect(live.approved).toBe(false);
    expect(live.reasons).toContain('Live trading is disabled. This check only approves paper mode.');
    expect(disabled.reasons).toEqual(expect.arrayContaining([
      'The assignment is disabled.',
      'Trading is not allowed on this account.',
    ]));
    expect(otherSymbol.reasons).toContain('The symbol is not assigned to this strategy.');
  });

  it('refuses an incomplete broker specification', () => {
    const decision = evaluatePaperRisk({
      limits: limits(),
      book: book(),
      spec: spec({ tickValue: 0, contractSize: 0 }),
      intent: intent(),
    });

    expect(decision.approved).toBe(false);
    expect(decision.reasons).toContain('Broker symbol specification is incomplete.');
    expect(decision.volume).toBeUndefined();
  });
});
