import {
  buildTradingDays,
  createLtfResolver,
  detectFvgAt,
  isPdhSweep,
  isPdlSweep,
  LSF_DEFAULT_SETTINGS,
  resolveDayStart,
  resolveLsfSettings,
  resolvePreviousDayLevels,
  runLsfEngine,
} from './index';
import type { LsfEngineResult, LsfSettings, PriceBar } from './types';
import {
  bar,
  bothSidesFixture,
  d1,
  DAY,
  day,
  flatBars,
  M15,
  MON,
  Ohlc,
  scripted,
  TUE,
  WED,
} from './__fixtures__/candles';

const SYMBOL = 'XAUUSD';
/** Most cases test the original rules: one target at PDH/PDL (Fib 0), no break-even (Fib TPs and break-even are covered below). */
const CLASSIC: Partial<LsfSettings> = { takeProfitRewardMultiple: 0, breakEvenAtR: 0, exitTarget: 1, fibTargets: [0], fibAnchor: 'PD' };
const FIB4 = [0.786, 0.618, 0.5, 0.382];

/** PDL sweep at b1, bullish FVG 2012–2015 confirmed at b3 (entry 2015, SL 2012). */
const BUY_SETUP_HEAD: Ohlc[] = [
  [2025, 2028, 2022, 2024],
  [2010, 2012, 1995, 2005],
  [2006, 2014, 2004, 2013],
  [2016, 2022, 2015, 2021],
];

function run(bars: PriceBar[], daily: PriceBar[], settings: Partial<LsfSettings> = {}, options = {}): LsfEngineResult {
  return runLsfEngine({
    symbol: SYMBOL,
    bars,
    d1: daily,
    settings: { ...LSF_DEFAULT_SETTINGS, ...CLASSIC, ...settings },
    options,
  });
}

function tuesday(rows: Ohlc[], fillerMid = 2030, settings: Partial<LsfSettings> = {}, options = {}) {
  const bars = [...flatBars(MON, 92, 2025), ...day(TUE, rows, fillerMid)];
  return run(bars, [d1(MON, 2050, 2000), d1(TUE, 2060, 1990)], settings, options);
}

const tueBar = (index: number) => TUE + index * M15;

describe('PDH/PDL levels', () => {
  it('1–2. takes PDH and PDL from the previous completed broker D1 candle', () => {
    const { bars, daily } = bothSidesFixture();
    const { days } = buildTradingDays(bars, daily, LSF_DEFAULT_SETTINGS, M15);
    const levels = resolvePreviousDayLevels(days, 1);
    expect(levels).toMatchObject({ pdh: 2050, pdl: 2000, source: 'D1', previousDayKey: '2026-01-05' });
  });

  it('never uses the forming day: the last day stays incomplete and is ranged from its own candles', () => {
    const { bars, daily } = bothSidesFixture();
    const { days } = buildTradingDays(bars, daily, LSF_DEFAULT_SETTINGS, M15);
    expect(days[1]).toMatchObject({ completed: false, source: 'M15' });
    const closed = buildTradingDays(bars, daily, LSF_DEFAULT_SETTINGS, M15, TUE + DAY);
    expect(closed.days[1]).toMatchObject({ completed: true, source: 'D1', high: 2051, low: 1995 });
  });

  it('falls back to candle ranges without D1 data and ignores a partial first day', () => {
    const bars = [...flatBars(MON + 40 * M15, 52, 2025), ...flatBars(TUE, 92, 2030), ...flatBars(WED, 10, 2030)];
    const { days } = buildTradingDays(bars, [], LSF_DEFAULT_SETTINGS, M15);
    expect(days[0].partial).toBe(true);
    expect(resolvePreviousDayLevels(days, 1)).toBeNull();
    expect(resolvePreviousDayLevels(days, 2)).toMatchObject({ pdh: 2031, pdl: 2029, source: 'M15' });
  });

  it('skips a short Sunday stub candle when picking the previous day', () => {
    const FRI = MON - 3 * DAY;
    const SUN = MON - DAY;
    const bars = [...flatBars(FRI, 92, 2075), ...flatBars(SUN + 88 * M15, 8, 2075), ...flatBars(MON, 20, 2075)];
    const daily = [d1(FRI, 2100, 2050), d1(SUN, 2200, 2000), d1(MON, 2080, 2070)];
    const skipping = buildTradingDays(bars, daily, LSF_DEFAULT_SETTINGS, M15);
    expect(skipping.days[1].short).toBe(true);
    expect(resolvePreviousDayLevels(skipping.days, 2)).toMatchObject({ pdh: 2100, pdl: 2050, previousDayKey: '2026-01-02' });
    const keeping = buildTradingDays(bars, daily, { ...LSF_DEFAULT_SETTINGS, skipShortDays: false }, M15);
    expect(resolvePreviousDayLevels(keeping.days, 2)).toMatchObject({ pdh: 2200, pdl: 2000 });
  });

  it('supports IST calendar days', () => {
    expect(resolveDayStart(MON, 'IST', [])).toBe(MON - 19_800);
    expect(resolveDayStart(MON + 66_599, 'IST', [])).toBe(MON - 19_800);
    expect(resolveDayStart(MON + 66_600, 'IST', [])).toBe(MON + DAY - 19_800);
  });
});

describe('sweep and FVG detectors', () => {
  it('3. a wick above PDH is a PDH sweep (strictly above)', () => {
    expect(isPdhSweep(bar(0, [2040, 2050.01, 2030, 2035]), 2050)).toBe(true);
    expect(isPdhSweep(bar(0, [2040, 2050, 2030, 2035]), 2050)).toBe(false);
  });

  it('4. a wick below PDL is a PDL sweep without needing a close back inside', () => {
    expect(isPdlSweep(bar(0, [2005, 2010, 1995, 1996]), 2000)).toBe(true);
    expect(isPdlSweep(bar(0, [2005, 2010, 2000, 2001]), 2000)).toBe(false);
  });

  it('5. detects a bullish FVG: low[0] > high[2]', () => {
    const bars = scripted(0, [[10, 12, 9, 11], [11, 16, 11, 15], [15, 18, 14, 17]]);
    expect(detectFvgAt(bars, 2)).toEqual({ direction: 'BULLISH', high: 14, low: 12 });
  });

  it('6. detects a bearish FVG: high[0] < low[2]', () => {
    const bars = scripted(0, [[20, 21, 18, 19], [19, 19, 14, 15], [15, 16, 13, 14]]);
    expect(detectFvgAt(bars, 2)).toEqual({ direction: 'BEARISH', high: 18, low: 16 });
  });

  it('records sweeps with direction, level, candle time and wick extreme', () => {
    const { bars, daily } = bothSidesFixture();
    const result = run(bars, daily);
    expect(result.sweeps.map((s) => [s.direction, s.level, s.wickExtreme, s.candleTime])).toEqual([
      ['PDL', 2000, 1995, tueBar(1)],
      ['PDH', 2050, 2051, tueBar(6)],
    ]);
  });
});

describe('setups', () => {
  it('7. BUY: PDL sweep → bullish FVG → limit at FVG high, SL FVG low, TP PDH', () => {
    const { bars, daily } = bothSidesFixture();
    const buy = run(bars, daily).signals.find((s) => s.side === 'BUY');
    expect(buy).toMatchObject({ entry: 2015, stopLoss: 2012, takeProfit: 2050, createdAt: tueBar(3) + M15 });
    expect(buy?.order).toMatchObject({ status: 'FILLED', filledAt: tueBar(5), fillPrice: 2015 });
    expect(buy?.trade).toMatchObject({ exit: 'TP', exitPrice: 2050, points: 35, exitTime: tueBar(6) });
  });

  it('8. SELL: PDH sweep → bearish FVG → limit at FVG low, SL FVG high, TP PDL', () => {
    const { bars, daily } = bothSidesFixture();
    const sell = run(bars, daily).signals.find((s) => s.side === 'SELL');
    expect(sell).toMatchObject({ entry: 2042, stopLoss: 2046, takeProfit: 2000 });
    expect(sell?.order).toMatchObject({ status: 'FILLED', filledAt: tueBar(10), fillPrice: 2042 });
    expect(sell?.trade).toMatchObject({ exit: 'TP', exitPrice: 2000, points: 42 });
  });

  it('9. BUY and SELL setups both trade on the same day', () => {
    const { bars, daily } = bothSidesFixture();
    const result = run(bars, daily);
    expect(result.signals.map((s) => [s.side, s.dayKey])).toEqual([
      ['BUY', '2026-01-06'],
      ['SELL', '2026-01-06'],
    ]);
  });

  it('never fills on the candle that created the order, and never pairs an FVG with a later sweep', () => {
    const { bars, daily } = bothSidesFixture();
    const result = run(bars, daily);
    for (const signal of result.signals) expect(signal.filledBarIndex).toBeGreaterThan(signal.createdBarIndex);
    for (const fvg of result.fvgs) {
      const sweep = result.sweeps.find((s) => s.sweepId === fvg.sweepId);
      expect(sweep && fvg.firstCandleTime >= sweep.candleTime).toBe(true);
      expect(sweep && fvg.createdTime > sweep.candleTime).toBe(true);
    }
  });

  it('moves a stop wider than 10 points to 10 by default, or skips the setup when asked', () => {
    const rows: Ohlc[] = [...BUY_SETUP_HEAD.slice(0, 3), [2026, 2032, 2025, 2031]];
    const skipped = tuesday(rows, 2030, { oversizedStopAction: 'SKIP' });
    expect(skipped.signals).toHaveLength(0);
    expect(skipped.skipped.map((s) => s.reason)).toEqual(['STOP_TOO_WIDE', 'STOP_TOO_WIDE']);
    const clamped = tuesday(rows, 2030);
    expect(clamped.signals[0]).toMatchObject({ entry: 2025, stopLoss: 2015, stopClamped: true });
  });

  it('requires PDH above the BUY entry', () => {
    const bars = [...flatBars(MON, 92, 2016), ...day(TUE, BUY_SETUP_HEAD, 2030)];
    const result = run(bars, [d1(MON, 2014, 2000)]);
    expect(result.signals.filter((s) => s.side === 'BUY')).toHaveLength(0);
    expect(result.skipped.some((s) => s.reason === 'TP_NOT_BEYOND_ENTRY')).toBe(true);
  });
});

describe('FVG lifecycle', () => {
  it('10a. a stop loss hit invalidates the zone', () => {
    const result = tuesday([...BUY_SETUP_HEAD, [2016, 2017, 2010, 2011]], 2011);
    expect(result.signals[0].trade).toMatchObject({ exit: 'SL', exitPrice: 2012, points: -3 });
    expect(result.fvgs[0]).toMatchObject({ status: 'INVALIDATED', invalidatedAt: tueBar(4) });
  });

  it('10b. a close beyond the zone invalidates an untraded zone', () => {
    const result = tuesday([...BUY_SETUP_HEAD, [2016, 2017, 2010, 2011]], 2011, { maxBuySetupsPerDay: 0 });
    expect(result.signals).toHaveLength(0);
    expect(result.fvgs[0]).toMatchObject({ status: 'INVALIDATED', blockedReason: 'DAILY_LIMIT' });
  });

  it('11. price entering the zone without closing beyond it mitigates the zone', () => {
    const result = tuesday([...BUY_SETUP_HEAD, [2016, 2017, 2013, 2016]], 2030, { maxBuySetupsPerDay: 0 });
    expect(result.fvgs[0]).toMatchObject({ status: 'MITIGATED', mitigatedAt: tueBar(4) });
  });

  it('keeps a zone tradable after TP until the stop is hit (re-entry within daily limits)', () => {
    const rows: Ohlc[] = [
      ...BUY_SETUP_HEAD,
      [2016, 2017, 2014, 2016],
      [2030, 2051, 2020, 2049],
      [2049, 2049, 2014, 2016],
      [2016, 2017, 2010, 2011],
    ];
    const result = tuesday(rows, 2011, { maxBuySetupsPerDay: 2 });
    const zone = result.fvgs.find((f) => f.low === 2012 && f.high === 2015);
    const onZone = result.signals.filter((s) => s.fvgId === zone?.fvgId);
    expect(onZone.map((s) => [s.sequence, s.trade?.exit])).toEqual([[0, 'TP'], [1, 'SL']]);
    expect(zone?.status).toBe('INVALIDATED');
  });
});

describe('pending orders', () => {
  it('12. expires a pending limit after 30 completed candles without a fill', () => {
    const result = tuesday(BUY_SETUP_HEAD, 2030);
    const order = result.signals[0].order;
    expect(order).toMatchObject({ status: 'EXPIRED', candlesElapsed: 30, closedAt: tueBar(33) });
    expect(result.fvgs[0].status).toBe('EXPIRED');
  });

  it('13. cancels pending orders at the daily reset and allows new setups the next day', () => {
    const bars = [
      ...flatBars(MON, 92, 2025),
      ...day(TUE, BUY_SETUP_HEAD, 2030),
      ...day(WED, [[2010, 2012, 1990, 2000], [2001, 2008, 1999, 2007], [2013, 2018, 2013, 2017]], 2017, 20),
    ];
    const daily = [d1(MON, 2050, 2000), d1(TUE, 2031, 1995), d1(WED, 2020, 1990)];
    const result = run(bars, daily, { pendingExpiryCandles: 200 });
    const [tue, wed] = result.signals;
    expect(tue.order).toMatchObject({ status: 'CANCELLED', reason: 'trading day reset', closedAt: WED });
    expect(result.fvgs[0]).toMatchObject({ status: 'EXPIRED', expiredAt: WED });
    expect(wed).toMatchObject({ side: 'BUY', dayKey: '2026-01-07', entry: 2013, stopLoss: 2012, takeProfit: 2031 });
  });

  it('14. never duplicates signals: daily limit, one active order per side, deterministic ids', () => {
    const { bars, daily } = bothSidesFixture();
    const first = run(bars, daily);
    expect(first.signals.filter((s) => s.side === 'BUY')).toHaveLength(1);
    expect(first.skipped.some((s) => s.side === 'BUY' && s.reason === 'DAILY_LIMIT')).toBe(true);
    const replay = run(bars, daily);
    expect(replay.signals.map((s) => s.signalId)).toEqual(first.signals.map((s) => s.signalId));
    expect(new Set(first.signals.map((s) => s.signalId)).size).toBe(first.signals.length);

    const twoAllowed = run(bars, daily, { maxBuySetupsPerDay: 2 });
    expect(twoAllowed.skipped.some((s) => s.side === 'BUY' && s.reason === 'SIDE_BUSY')).toBe(true);
  });
});

describe('15. execution simulation', () => {
  const ambiguousRows: Ohlc[] = [...BUY_SETUP_HEAD, [2016, 2017, 2014, 2016], [2030, 2051, 2010, 2030]];

  it('takes the stop conservatively when SL and TP share a candle without lower-timeframe data', () => {
    const trade = tuesday(ambiguousRows, 2030).signals[0].trade;
    expect(trade).toMatchObject({ exit: 'SL', ambiguous: true, resolution: 'CONSERVATIVE', points: -3 });
  });

  it('resolves the shared candle with lower-timeframe candles when available', () => {
    const ltf = [bar(tueBar(5), [2030, 2051, 2029, 2050]), bar(tueBar(5) + 60, [2050, 2050, 2010, 2011])];
    const trade = tuesday(ambiguousRows, 2030, {}, { ltfResolver: createLtfResolver(ltf) }).signals[0].trade;
    expect(trade).toMatchObject({ exit: 'TP', ambiguous: true, resolution: 'LTF', points: 35 });
  });

  it('applies spread to BUY fills and slippage to stop exits', () => {
    const result = tuesday([...BUY_SETUP_HEAD, [2016, 2017, 2014.5, 2016]], 2030, { pendingExpiryCandles: 200 }, { spreadPoints: 0.6 });
    expect(result.signals[0].order.status).toBe('PENDING');
    const stopped = tuesday([...BUY_SETUP_HEAD, [2016, 2017, 2010, 2011]], 2011, {}, { slippagePoints: 0.2 });
    expect(stopped.signals[0].trade).toMatchObject({ exit: 'SL', exitPrice: 2011.8 });
  });

  it('maps numeric strategy params to settings, never allowing a stop cap above 10', () => {
    expect(resolveLsfSettings({})).toEqual(LSF_DEFAULT_SETTINGS);
    expect(resolveLsfSettings({ maxStopPoints: 25, pdDayMode: 1, oversizedStopAction: 0 } as Record<string, number>)).toMatchObject({
      maxStopLossPoints: 10,
      dayMode: 'IST',
      oversizedStopAction: 'CLAMP',
    });
  });
});

describe('take profit and break-even', () => {
  const defaults = { takeProfitRewardMultiple: 3, breakEvenAtR: 1 };
  const FILL: Ohlc = [2016, 2017, 2014.5, 2016];

  it('caps a target at entry + 3R when that is nearer than the Fib level', () => {
    const result = tuesday([...BUY_SETUP_HEAD, FILL, [2016, 2025, 2016, 2024]], 2030, { ...defaults, breakEvenAtR: 0 });
    const signal = result.signals[0];
    expect(signal).toMatchObject({ entry: 2015, stopLoss: 2012, takeProfit: 2024, takeProfitSource: 'R_MULTIPLE', rewardRisk: 3 });
    expect(signal.trade).toMatchObject({ exit: 'TP', exitPrice: 2024, points: 9 });
  });

  it('keeps the Fib level when it is nearer than the R cap', () => {
    const signal = tuesday([...BUY_SETUP_HEAD, FILL], 2030, { takeProfitRewardMultiple: 20 }).signals[0];
    expect(signal).toMatchObject({ takeProfit: 2050, takeProfitSource: 'FIB' });
  });

  it('TP1–TP4 are Fib retracement 0.786 / 0.618 / 0.5 / 0.382 with 0 at PDH and 1 at the FVG entry; TP2 closes', () => {
    const result = tuesday([...BUY_SETUP_HEAD, FILL, [2016, 2032, 2016, 2031], [2031, 2038, 2030, 2037]], 2037, {
      takeProfitRewardMultiple: 0, breakEvenAtR: 0, exitTarget: 2, fibTargets: FIB4,
    });
    const signal = result.signals[0];
    // PDH 2050, entry 2015: 2050 − 0.786 × 35 = 2022.49 … 2050 − 0.382 × 35 = 2036.63
    expect(signal.takeProfits).toEqual([2022.49, 2028.37, 2032.5, 2036.63]);
    expect(signal.takeProfit).toBe(2028.37);
    expect(signal.trade).toMatchObject({ exit: 'TP', exitPrice: 2028.37, targetsHit: [true, true, false, false] });
  });

  it('matches a TradingView Fib drawn from PDH (0) to the entry (1)', () => {
    // 15 Dec example: entry 3670.481, PDH 3746.668 → 3686.785 / 3699.584 / 3708.574 / 3717.564.
    const anchor = 3746.668;
    const entry = 3670.481;
    const levels = FIB4.map((level) => Math.round((anchor + level * (entry - anchor)) * 100) / 100);
    expect(levels).toEqual([3686.79, 3699.58, 3708.57, 3717.56]);
  });

  it('can anchor the Fib at the day high so far instead of PDH', () => {
    // Tuesday high before the signal is 2028 (b0); entry 2015 → 2028 − level × 13.
    const signal = tuesday([...BUY_SETUP_HEAD, FILL], 2030, { fibAnchor: 'DAY', fibTargets: FIB4, exitTarget: 2 }).signals[0];
    expect(signal.takeProfits).toEqual([2017.78, 2019.97, 2021.5, 2023.03]);
    expect(signal.takeProfit).toBe(2019.97);
  });

  it('records how far price went in profit before a stop', () => {
    const result = tuesday([...BUY_SETUP_HEAD, FILL, [2016, 2030, 2016, 2017], [2017, 2017.5, 2010, 2011]], 2011, {
      takeProfitRewardMultiple: 0, breakEvenAtR: 0, exitTarget: 4, fibTargets: FIB4,
    });
    expect(result.signals[0].trade).toMatchObject({
      exit: 'SL', maxFavorablePrice: 2030, maxFavorablePoints: 15, targetsHit: [true, true, false, false],
    });
  });

  it('moves the stop to entry after a close at +1R and exits flat when price returns', () => {
    const result = tuesday(
      [...BUY_SETUP_HEAD, FILL, [2016, 2019, 2016, 2018.5], [2018, 2018.5, 2010, 2011]],
      2011,
      { takeProfitRewardMultiple: 0, breakEvenAtR: 1 },
    );
    const signal = result.signals[0];
    expect(signal.breakEvenAt).toBe(tueBar(5) + M15);
    expect(signal).toMatchObject({ stopLoss: 2015, initialStopLoss: 2012 });
    expect(signal.trade).toMatchObject({ exit: 'SL', exitPrice: 2015, points: 0, breakEven: true });
    expect(result.events.some((event) => event.type === 'BREAK_EVEN')).toBe(true);
  });

  it('does not move the stop before a candle closes at +1R (a wick is not enough)', () => {
    const result = tuesday(
      [...BUY_SETUP_HEAD, FILL, [2016, 2019, 2016, 2017], [2017, 2017.5, 2010, 2011]],
      2011,
      { takeProfitRewardMultiple: 0, breakEvenAtR: 1 },
    );
    expect(result.signals[0].breakEvenAt).toBeUndefined();
    expect(result.signals[0].trade).toMatchObject({ exit: 'SL', exitPrice: 2012, points: -3 });
  });

  it('SL trail: halfway to the only target the stop moves to the entry; off, the SL is hit', () => {
    const rows: Ohlc[] = [...BUY_SETUP_HEAD, FILL, [2016, 2034, 2016, 2033], [2033, 2033.5, 2010, 2011]];
    const on = tuesday(rows, 2011, { slTrail: true }).signals[0];
    expect(on).toMatchObject({ stepTarget: 2032.5, stepAt: tueBar(5), trade: { exitPrice: 2015 } });
    expect(tuesday(rows, 2011).signals[0].trade).toMatchObject({ exit: 'SL', exitPrice: 2012 });
    expect(resolveLsfSettings({ slTrail: 1 }).slTrail).toBe(true);
    expect(resolveLsfSettings({}).slTrail).toBe(false);
  });

  it('maps takeProfitR and breakEvenAtR params', () => {
    expect(resolveLsfSettings({})).toMatchObject({ takeProfitRewardMultiple: 0, breakEvenAtR: 1, exitTarget: 2, fibAnchor: 'PD', fibTargets: FIB4 });
    expect(resolveLsfSettings({ takeProfitR: 0, breakEvenAtR: 0 })).toMatchObject({ takeProfitRewardMultiple: 0, breakEvenAtR: 0 });
  });
});

describe('daily limit counts filled trades; tiny gaps are ignored', () => {
  it('an order that expires unfilled does not use the daily limit, so a later FVG still trades', () => {
    const rows: Ohlc[] = [
      ...BUY_SETUP_HEAD,
      [2016, 2018, 2015.5, 2017],
      [2017, 2020, 2016.5, 2019],
      [2019, 2022, 2018.5, 2021],
      [2021, 2023, 2020, 2022],
      [2022, 2027, 2022, 2026],
      [2026, 2030, 2025, 2029],
    ];
    const result = tuesday(rows, 2035, { pendingExpiryCandles: 3 });
    expect(result.signals[0].order.status).toBe('EXPIRED');
    expect(result.signals).toHaveLength(2);
    expect(result.signals[1]).toMatchObject({ entry: 2025, stopLoss: 2023 });
    expect(result.skipped.some((row) => row.reason === 'DAILY_LIMIT')).toBe(false);
  });

  it('skips an FVG smaller than the 1-point default', () => {
    const rows: Ohlc[] = [
      [2025, 2028, 2022, 2024],
      [2010, 2014, 1995, 2005],
      [2006, 2014, 2004, 2013],
      [2015, 2016, 2014.5, 2016],
    ];
    const result = tuesday(rows, 2014);
    expect(result.signals).toHaveLength(0);
    expect(result.skipped[0]).toMatchObject({ reason: 'MIN_FVG_SIZE' });
  });
});
