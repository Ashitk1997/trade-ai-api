import { createManagedTradePlan, resolveAutoTradeRisk } from './auto-trade-trailing.util';
import {
  noteFavorablePrice,
  positionCloseMarkPrice,
  profitProtectLevel,
  resolveProfitProtectMinMfe,
  shouldBookProfitProtect,
} from './profit-protect.util';

describe('profit-protect.util', () => {
  it('uses the executable close quote for trail and profit checks', () => {
    expect(positionCloseMarkPrice('BUY', { bid: 4102.7, ask: 4103 })).toBe(4102.7);
    expect(positionCloseMarkPrice('SELL', { bid: 4097, ask: 4097.3 })).toBe(4097.3);
  });

  const risk = resolveAutoTradeRisk({
    strategyParams: { stopLossPoints: 10, takeProfitPoints: 15, takeProfit2Points: 25 },
  });
  const plan = createManagedTradePlan({
    ticket: 1,
    side: 'BUY',
    entryPrice: 4101,
    symbol: 'XAUUSD',
    risk,
  });

  it('keeps the HIGH even when profit protect resets the best price', () => {
    const fresh = createManagedTradePlan({ ticket: 2, side: 'SELL', entryPrice: 4100, symbol: 'XAUUSD', risk });
    const moved = noteFavorablePrice(fresh, 4090);
    expect(moved).toMatchObject({ maxFavorablePrice: 4090, highPrice: 4090 });
    // Profit protect books a part and starts the best price again from the mark.
    const reset = noteFavorablePrice({ ...moved, maxFavorablePrice: 4095 }, 4096);
    expect(reset).toMatchObject({ maxFavorablePrice: 4095, highPrice: 4090 });
  });

  it('books profit after price gives back half of the best move, still above entry', () => {
    plan.maxFavorablePrice = 4120;
    expect(profitProtectLevel(plan)).toBe(4110.5);
    expect(shouldBookProfitProtect(plan, 4110, 10)).toBe(true);
    expect(shouldBookProfitProtect(plan, 4111, 10)).toBe(false);
    expect(shouldBookProfitProtect(plan, 4095, 10)).toBe(false);
  });

  it('honors custom retrace percent for trigger floor', () => {
    plan.maxFavorablePrice = 4120;
    expect(profitProtectLevel(plan, 30)).toBe(4114.3);
    expect(shouldBookProfitProtect(plan, 4114, 10, 30)).toBe(true);
    expect(shouldBookProfitProtect(plan, 4115, 10, 30)).toBe(false);
  });

  it('all strategies gate profit protect on % of initial risk, not fixed points', () => {
    plan.baselineStopLoss = 4091;
    const minMfe = resolveProfitProtectMinMfe(plan, { strategyId: 'MTF_TREND_FOLLOWING' });
    expect(minMfe).toBe(5);
    plan.maxFavorablePrice = 4107;
    expect(shouldBookProfitProtect(plan, 4103, minMfe)).toBe(true);
  });

  it('needs at least minFavorablePoints before booking', () => {
    plan.maxFavorablePrice = 4105;
    expect(shouldBookProfitProtect(plan, 4102, 10)).toBe(false);
    plan.maxFavorablePrice = 4111;
    expect(shouldBookProfitProtect(plan, 4105.5, 10)).toBe(true);
  });
});
