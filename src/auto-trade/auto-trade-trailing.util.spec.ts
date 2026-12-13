import {
  computeLadderTrailUpdate,
  computeTrailUpdate,
  createManagedTradePlan,
  createStructuralManagedTradePlan,
  mergeLiveStrategyParams,
  mergeSessionTradeLevels,
  resolveAutoTradeRisk,
  resolveLevelEntryPrice,
  reanchorStopsToMarket,
  stopsValidForBroker,
} from './auto-trade-trailing.util';

describe('auto-trade-trailing.util', () => {
  const risk = resolveAutoTradeRisk({
    strategyParams: { stopLossPoints: 5, takeProfitPoints: 10, takeProfit2Points: 20, trailBufferPoints: 2 },
  });

  it('reanchors sell stops when live bid is above the signal bar entry', () => {
    const anchored = reanchorStopsToMarket({
      symbol: 'XAUUSD',
      side: 'SELL',
      levelEntry: 4068,
      marketPrice: 4073.9,
      stopLoss: 4073,
      takeProfit: 4063,
    });
    expect(anchored.stopLoss).toBeGreaterThan(4073.9);
    expect(anchored.takeProfit).toBeLessThan(4073.9);
    expect(stopsValidForBroker('SELL', 4073.9, anchored.stopLoss, anchored.takeProfit, 'XAUUSD')).toBe(true);
  });

  it('builds TP1/TP2 levels from strategy risk', () => {
    const plan = createManagedTradePlan({
      ticket: 1,
      side: 'BUY',
      entryPrice: 2650,
      symbol: 'XAUUSD',
      risk,
    });
    expect(plan.stopLoss).toBe(2645);
    expect(plan.takeProfit1).toBe(2660);
    expect(plan.takeProfit2).toBe(2670);
  });

  it('trails SL to % of wick high move before TP1', () => {
    const plan = createManagedTradePlan({
      ticket: 1,
      side: 'BUY',
      entryPrice: 2650,
      symbol: 'XAUUSD',
      risk,
    });
    plan.maxFavorablePrice = 2650;
    const update = computeTrailUpdate({
      side: 'BUY',
      markPrice: 2662,
      plan,
      trailBufferPoints: 2,
      symbol: 'XAUUSD',
      peakLockPct: 50,
    });
    expect(update?.nextStage).toBe(1);
    expect(update?.stopLoss).toBe(2656);
    plan.trailStage = update!.nextStage;
    plan.stopLoss = update!.stopLoss;
    plan.maxFavorablePrice = 2662;
    expect(computeTrailUpdate({
      side: 'BUY',
      markPrice: 2662,
      plan,
      trailBufferPoints: 2,
      symbol: 'XAUUSD',
      peakLockPct: 50,
    })).toBeNull();
  });

  it('ratchets % trail when peak extends past TP2', () => {
    const plan = createManagedTradePlan({
      ticket: 1,
      side: 'BUY',
      entryPrice: 2650,
      symbol: 'XAUUSD',
      risk,
    });
    plan.maxFavorablePrice = 2672;
    plan.trailStage = 2;
    plan.stopLoss = 2660;
    const update = computeTrailUpdate({
      side: 'BUY',
      markPrice: 2672,
      plan,
      trailBufferPoints: 2,
      symbol: 'XAUUSD',
      peakLockPct: 50,
    });
    expect(update?.nextStage).toBe(2);
    expect(update?.stopLoss).toBe(2661);
  });

  it('continues % trail when price extends past TP2', () => {
    const plan = createManagedTradePlan({
      ticket: 1,
      side: 'BUY',
      entryPrice: 4101,
      symbol: 'XAUUSD',
      risk: resolveAutoTradeRisk({
        strategyParams: { stopLossPoints: 10, takeProfitPoints: 15, takeProfit2Points: 25, trailBufferPoints: 2 },
      }),
    });
    plan.maxFavorablePrice = 4132;
    plan.trailStage = 2;
    plan.stopLoss = 4116;
    const update = computeTrailUpdate({
      side: 'BUY',
      markPrice: 4132,
      plan,
      trailBufferPoints: 2,
      symbol: 'XAUUSD',
      peakLockPct: 50,
    });
    expect(update?.nextStage).toBeGreaterThanOrEqual(2);
    expect(update?.stopLoss).toBeCloseTo(4116.5, 2);
  });

  it('prefers strategyParams over stale session stop fields', () => {
    const risk = resolveAutoTradeRisk({
      strategyParams: { stopLossPoints: 5, takeProfitPoints: 10, takeProfit2Points: 20 },
      stopLossPoints: 1,
      takeProfitPoints: 2,
    });
    expect(risk.stopLossPoints).toBe(5);
    expect(risk.takeProfitPoints).toBe(10);
    expect(risk.takeProfit2Points).toBe(20);
  });

  it('peak % trail with structural TPs', () => {
    const plan = createStructuralManagedTradePlan({
      ticket: 1,
      side: 'SELL',
      entryPrice: 4100,
      stopLoss: 4110,
      takeProfit1: 4066.67,
      takeProfit2: 4033.33,
      takeProfit3: 4000,
    });
    plan.maxFavorablePrice = 4066;
    let update = computeLadderTrailUpdate({
      side: 'SELL',
      markPrice: 4066,
      plan,
      trailBufferPoints: 2,
      symbol: 'XAUUSD',
      peakLockPct: 50,
    });
    expect(update?.nextStage).toBe(1);
    expect(update?.stopLoss).toBeCloseTo(4083, 1);
    plan.trailStage = update!.nextStage;
    plan.stopLoss = update!.stopLoss;
    plan.maxFavorablePrice = 4033;
    update = computeLadderTrailUpdate({
      side: 'SELL',
      markPrice: 4033,
      plan,
      trailBufferPoints: 2,
      symbol: 'XAUUSD',
      peakLockPct: 50,
    });
    expect(update?.nextStage).toBe(2);
    expect(update?.stopLoss).toBeCloseTo(4066.5, 1);
    plan.maxFavorablePrice = 3990;
    plan.trailStage = 3;
    plan.stopLoss = update!.stopLoss;
    update = computeLadderTrailUpdate({
      side: 'SELL',
      markPrice: 3990,
      plan,
      trailBufferPoints: 2,
      symbol: 'XAUUSD',
      peakLockPct: 50,
    });
    expect(update?.stopLoss).toBeCloseTo(4045, 1);
  });

  it('uses strategy TPs when session TP points are 0', () => {
    const risk = resolveAutoTradeRisk({
      strategyParams: { takeProfitPoints: 0, takeProfit2Points: 0, takeProfit3Points: 0, stopLossPoints: 10 },
      takeProfitPoints: 0,
      takeProfit2Points: 0,
      takeProfit3Points: 0,
      stopLossPoints: 10,
    });
    const merged = mergeSessionTradeLevels({
      symbol: 'XAUUSD',
      side: 'BUY',
      entryPrice: 2650,
      risk,
      strategyLevels: {
        stopLoss: 2642,
        takeProfit1: 2655,
        takeProfit2: 2662,
        takeProfit3: 2670,
      },
    });
    expect(merged.takeProfit1).toBe(2655);
    expect(merged.takeProfit3).toBe(2670);
    expect(merged.stopLoss).toBe(2642);
  });

  it('overrides strategy TPs when session TP points are set', () => {
    const risk = resolveAutoTradeRisk({
      strategyParams: { takeProfitPoints: 15, takeProfit2Points: 25, takeProfit3Points: 0, stopLossPoints: 10 },
    });
    const merged = mergeSessionTradeLevels({
      symbol: 'XAUUSD',
      side: 'BUY',
      entryPrice: 2650,
      risk,
      strategyLevels: {
        stopLoss: 2638,
        takeProfit1: 2655,
        takeProfit2: 2662,
        takeProfit3: 2670,
      },
    });
    expect(merged.takeProfit1).toBe(2665);
    expect(merged.takeProfit2).toBe(2675);
    expect(merged.takeProfit3).toBe(2670);
  });

  it('caps structural stop loss at max SL points', () => {
    const risk = resolveAutoTradeRisk({ strategyParams: { stopLossPoints: 10 } });
    const merged = mergeSessionTradeLevels({
      symbol: 'XAUUSD',
      side: 'BUY',
      entryPrice: 2650,
      risk,
      strategyLevels: { stopLoss: 2635 },
    });
    expect(merged.stopLoss).toBe(2640);
  });

  it('uses last bar close for EMA level entry like the chart', () => {
    expect(
      resolveLevelEntryPrice({
        strategyId: 'EMA_CROSS',
        side: 'BUY',
        tickAsk: 4126.1,
        tickBid: 4125.9,
        lastBarClose: 4125.76,
      }),
    ).toBe(4125.76);
  });

  it('mergeLiveStrategyParams fills catalog defaults like backtest', () => {
    const merged = mergeLiveStrategyParams('SMC_GOLD_CHALLENGE', { strategyParams: { stopLossPoints: 8 } });
    expect(merged.swingLeft).toBe(3);
    expect(merged.h1SetupExpiryCandles).toBe(8);
    expect(merged.stopLossPoints).toBe(8);
    expect(merged.takeProfit2Points).toBe(20);
  });

  it('mergeLiveStrategyParams does not mix primary session params into add-on watches', () => {
    const merged = mergeLiveStrategyParams(
      'SMC_GOLD_CHALLENGE',
      {
        strategyId: 'GOLD_SCALP',
        strategyParams: { goldLot: 0.01, stopLossPoints: 50 },
      },
      { stopLossPoints: 8 },
    );
    expect(merged.swingLeft).toBe(3);
    expect((merged as Record<string, unknown>).goldLot).toBeUndefined();
    expect(merged.stopLossPoints).toBe(8);
  });

});
