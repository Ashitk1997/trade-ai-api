import { Bar, Setup, Strategy } from '../strategy/strategy.types';
import { findStrategy } from '../strategy/strategy.registry';
import { optionCharges } from './charges';
import { impliedVolatility, nearestExpiry, optionPremium, tradesOn, tradingDaysLeft, volatilityFromVix } from './premium';
import { BacktestTrade, summarize } from './report';
import { decideWaiting } from '../engine/rules';
import { followSetup, groupMinutes, optionPrice, runDay } from './simulate';

const DAY = '2026-06-10'; // a Wednesday
const at = (time: string, day = DAY) => Date.parse(`${day}T${time}:00+05:30`) / 1000;
const bar = (time: string, open: number, high: number, low: number, close: number): Bar => ({
  time: at(time), open, high, low, close,
});
const flat = (time: string, price = 100) => bar(time, price, price, price, price);

const BUY: Setup = { side: 'BUY', entry: 110, stopLoss: 90, target: 150, barTime: at('10:00') };
const SELL: Setup = { side: 'SELL', entry: 90, stopLoss: 110, target: 50, barTime: at('10:00') };
const follow = (setup: Setup, ...bars: Bar[]) => followSetup(setup, at('10:15'), bars);
const trail = (settings: object, setup: Setup, ...bars: Bar[]) => followSetup(setup, at('10:15'), bars, settings);

describe('following a setup', () => {
  it('enters at the level and leaves at the target', () => {
    const result = follow(BUY, bar('10:14', 200, 200, 1, 200), flat('10:15'), bar('10:16', 100, 112, 99, 111), bar('10:20', 111, 155, 111, 150));
    expect(result).toMatchObject({
      reason: 'TARGET', entry: { spot: 110, atOpen: false, bar: { time: at('10:16') } }, exit: { spot: 150, bar: { time: at('10:20') } },
    });
    expect(follow(SELL, bar('10:15', 100, 101, 89, 90), bar('10:16', 90, 95, 45, 60))).toMatchObject({ reason: 'TARGET', exit: { spot: 50 } });
  });

  it('counts the stop when one minute touches both levels', () => {
    expect(follow(BUY, bar('10:15', 100, 112, 99, 111), bar('10:16', 111, 160, 85, 120))).toMatchObject({ reason: 'STOP_LOSS', exit: { spot: 90 } });
    expect(follow(BUY, bar('10:15', 100, 160, 85, 120))).toMatchObject({ reason: 'STOP_LOSS' });
    expect(follow(SELL, bar('10:15', 100, 115, 85, 100))).toMatchObject({ reason: 'STOP_LOSS', exit: { spot: 110 } });
  });

  it('uses the opening price after a gap, not the level', () => {
    expect(follow(BUY, bar('10:15', 120, 121, 119, 120), bar('10:16', 80, 82, 79, 80))).toMatchObject({
      entry: { spot: 120, atOpen: true }, exit: { spot: 80, atOpen: true }, reason: 'STOP_LOSS',
    });
  });

  it('drops a setup whose stop, target or 15:15 comes before the entry', () => {
    expect(follow(BUY, bar('10:15', 100, 105, 89, 100), bar('10:16', 100, 120, 100, 110))).toBeNull();
    expect(follow(BUY, bar('10:15', 151, 152, 150, 151))).toBeNull();
    expect(follow(BUY, flat('10:15'), bar('15:15', 100, 120, 100, 110))).toBeNull();
    expect(follow(BUY, flat('10:15'))).toBeNull();
  });

  it('squares off at the 15:15 price, and knows no result without candles up to then', () => {
    const entry = bar('10:15', 100, 112, 99, 111);
    expect(follow(BUY, entry, bar('15:14', 111, 115, 111, 115), bar('15:15', 116, 160, 80, 116))).toMatchObject({
      reason: 'SQUARE_OFF', exit: { spot: 116, atOpen: true },
    });
    expect(follow(BUY, entry, flat('12:00', 111))).toBe('NO_DATA');
  });
});

describe('no chasing: past halfway to the target, a breakout waits for the index to come back', () => {
  // BUY: entry 110, target 150, so the line is 130. SELL: entry 90, target 50, line 70.
  afterEach(() => { delete process.env.INDIA_ENTRY_CHASE_LIMIT; });

  it('decideWaiting: waits past the line, enters between the entry and it; SL and target still end it', () => {
    const trade = { side: 'BUY' as const, entryType: 'STOP' as const, spotEntry: 110, spotStop: 90, spotTarget: 150, target1Done: false, tradingDay: DAY };
    expect(decideWaiting(trade, 135, at('10:20'))).toBe('WAIT');
    expect(decideWaiting(trade, 129, at('10:21'))).toBe('ENTER');
    expect(decideWaiting(trade, 150, at('10:22'))).toBe('MISSED');
    expect(decideWaiting(trade, 90, at('10:22'))).toBe('INVALIDATED');
    const sell = { ...trade, side: 'SELL' as const, spotEntry: 90, spotStop: 110, spotTarget: 50 };
    expect(decideWaiting(sell, 65, at('10:20'))).toBe('WAIT');
    expect(decideWaiting(sell, 71, at('10:20'))).toBe('ENTER');
    // A limit entry is not a chase.
    expect(decideWaiting({ ...trade, entryType: 'LIMIT' as const, spotEntry: 140 }, 135, at('10:20'))).toBe('ENTER');
  });

  it('backtest: a minute opening past the line enters only when it comes back, at the line', () => {
    expect(follow(BUY, bar('10:15', 135, 140, 131, 138), bar('10:16', 138, 139, 125, 127), bar('10:20', 127, 155, 127, 150))).toMatchObject({
      reason: 'TARGET', entry: { spot: 130, atOpen: false, bar: { time: at('10:16') } },
    });
    // Never back: no trade; on to the target first: dropped.
    expect(follow(BUY, bar('10:15', 135, 140, 131, 138))).toBeNull();
    expect(follow(BUY, bar('10:15', 135, 152, 131, 151))).toBeNull();
    expect(follow(SELL, bar('10:15', 65, 72, 64, 70), bar('10:16', 70, 70, 45, 50))).toMatchObject({ reason: 'TARGET', entry: { spot: 70 } });
  });

  it('INDIA_ENTRY_CHASE_LIMIT=off removes the rule; another share moves the line', () => {
    process.env.INDIA_ENTRY_CHASE_LIMIT = 'off';
    expect(follow(BUY, bar('10:15', 135, 140, 131, 138), bar('10:16', 138, 155, 138, 150))).toMatchObject({ reason: 'TARGET', entry: { spot: 135, atOpen: true } });
    process.env.INDIA_ENTRY_CHASE_LIMIT = '0.25'; // line 120
    expect(follow(BUY, bar('10:15', 125, 126, 121, 122))).toBeNull();
    expect(follow(BUY, bar('10:15', 125, 126, 121, 122), bar('10:16', 122, 123, 118, 119), bar('10:17', 119, 155, 119, 150)))
      .toMatchObject({ reason: 'TARGET', entry: { spot: 120 } });
  });
});

describe('a trailing stop', () => {
  const ONE_R = { trailStartR: 1, trailDistanceR: 1 }; // R is 20 points for BUY and SELL

  it('starts at the set profit, follows the best price from the next minute, and never moves back', () => {
    // 131 is 21 points beyond the entry 110: the stop moves to 111, but only after this minute.
    expect(trail(ONE_R, BUY, bar('10:15', 111, 131, 105, 125), bar('10:16', 125, 126, 110, 112))).toMatchObject({
      reason: 'TRAILING_STOP', entry: { spot: 111 }, exit: { spot: 111, bar: { time: at('10:16') } },
    });
    expect(trail(ONE_R, BUY, bar('10:15', 111, 129, 105, 125), bar('10:16', 125, 126, 89, 112))).toMatchObject({ reason: 'STOP_LOSS', exit: { spot: 90 } });
    expect(trail(ONE_R, BUY, bar('10:15', 111, 140, 111, 125), bar('10:16', 125, 126, 121, 122), bar('10:17', 122, 123, 119, 120)))
      .toMatchObject({ reason: 'TRAILING_STOP', exit: { spot: 120, bar: { time: at('10:17') } } });
    expect(trail({ trailStartR: 0.5, trailDistanceR: 0.5 }, SELL, bar('10:15', 89, 95, 79, 85), bar('10:16', 85, 100, 84, 99)))
      .toMatchObject({ reason: 'TRAILING_STOP', exit: { spot: 89 } });
  });

  it('keeps the target, or without it holds until the stop or 15:15', () => {
    expect(trail(ONE_R, BUY, bar('10:15', 111, 155, 111, 150))).toMatchObject({ reason: 'TARGET', exit: { spot: 150 } });
    const noTarget = { ...ONE_R, trailRemoveTarget: true };
    expect(trail(noTarget, BUY, bar('10:15', 111, 155, 111, 150), bar('10:16', 150, 160, 141, 150), bar('10:17', 150, 151, 139, 140))).toMatchObject({ reason: 'TRAILING_STOP', exit: { spot: 140 } });
    expect(trail(noTarget, BUY, bar('10:15', 111, 155, 111, 150), bar('15:15', 152, 152, 152, 152))).toMatchObject({ reason: 'SQUARE_OFF', exit: { spot: 152 } });
  });

  it('works with TP1: half is sold there, and the rest is stopped at the entry or the trailing stop', () => {
    const LIMIT: Setup = { side: 'BUY', entryType: 'LIMIT', entry: 100, stopLoss: 90, target1: 110, target: 120, barTime: at('10:00') };
    expect(trail({ trailStartR: 1.5, trailDistanceR: 1 }, LIMIT, bar('10:15', 101, 102, 99, 101), bar('10:16', 101, 116, 101, 112), bar('10:17', 112, 113, 105, 106)))
      .toMatchObject({ partial: { spot: 110 }, reason: 'TRAILING_STOP', exit: { spot: 106 } });
    expect(trail({ trailStartR: 1.5, trailDistanceR: 1 }, LIMIT, bar('10:15', 101, 102, 99, 101), bar('10:16', 101, 112, 101, 112), bar('10:17', 112, 113, 99, 106)))
      .toMatchObject({ partial: { spot: 110 }, reason: 'BREAKEVEN', exit: { spot: 100 } });
  });
});

describe('calculated option prices', () => {
  const option = { type: 'CE' as const, strike: 25850, expiry: '2026-12-22', time: Date.parse('2026-12-15T10:15:00+05:30') / 1000 };

  it('are close to the known result, and fall with the index and with time', () => {
    const price = optionPremium(option, 25850, 0.14);
    expect(price).toBeGreaterThan(200); // 0.4 x spot x volatility x root of the time, plus interest
    expect(price).toBeLessThan(215);
    expect(optionPremium(option, 25800, 0.14)).toBeLessThan(price - 20);
    expect(optionPremium({ ...option, type: 'PE' }, 25800, 0.14)).toBeGreaterThan(optionPremium({ ...option, type: 'PE' }, 25850, 0.14));
    expect(optionPremium({ ...option, time: option.time + 5 * 86_400 }, 25850, 0.14)).toBeLessThan(price * 0.7);
    const end = { ...option, time: Date.parse('2026-12-22T15:29:00+05:30') / 1000 };
    expect(optionPremium(end, 25950, 0.14)).toBeCloseTo(100, 0);
    expect(optionPremium(end, 25000, 0.14)).toBe(0.05);
    expect(impliedVolatility(option, 25850, price)).toBeCloseTo(0.14, 3);
    expect(volatilityFromVix('BANKNIFTY', 15)).toBeCloseTo(0.189);
  });

  it('lose most of their time value in the session, as real ones do', () => {
    const left = (time: string) => tradingDaysLeft(Date.parse(`${time}:00+05:30`) / 1000, '2026-12-22');
    // Tuesday 15 to Tuesday 22 December: six sessions, four nights and a weekend.
    expect(left('2026-12-15T09:15')).toBeCloseTo(6 * 0.52 + 4 * 0.25 + 0.45);
    expect(left('2026-12-15T09:15') - left('2026-12-15T15:30')).toBeCloseTo(0.52);
    expect(left('2026-12-15T15:30') - left('2026-12-16T09:15')).toBeCloseTo(0.25);
    expect(left('2026-12-18T15:30') - left('2026-12-21T09:15')).toBeCloseTo(0.45);
    expect(left('2026-12-22T15:30')).toBeCloseTo(0);
    // Bought at 09:20 and sold at 15:20 with the index unchanged: about 6 percent less, not 2 (calendar hours).
    const at = (time: string) => optionPremium({ ...option, time: Date.parse(`2026-12-15T${time}:00+05:30`) / 1000 }, 25850, 0.14);
    expect(at('15:20') / at('09:20')).toBeGreaterThan(0.92);
    expect(at('15:20') / at('09:20')).toBeLessThan(0.96);
  });

  it('use the nearest expiry, also when it moved to the day before a holiday', () => {
    const all = (from: string, count: number, ...holidays: string[]) => new Set(
      Array.from({ length: count }, (_, i) => new Date(Date.parse(from) + i * 86_400_000))
        .filter((date) => ![0, 6].includes(date.getUTCDay())).map((date) => date.toISOString().slice(0, 10))
        .filter((day) => !holidays.includes(day)),
    );
    const none = new Set<string>();
    expect(nearestExpiry('NIFTY', '2026-12-15', none)).toBe('2026-12-15');
    expect(nearestExpiry('NIFTY', '2026-12-16', none)).toBe('2026-12-22');
    expect(nearestExpiry('SENSEX', '2026-12-16', none)).toBe('2026-12-17');
    expect(nearestExpiry('BANKNIFTY', '2026-12-02', none)).toBe('2026-12-29');
    expect(nearestExpiry('BANKNIFTY', '2026-12-30', none)).toBe('2027-01-26');
    const january = all('2027-01-01', 31, '2027-01-26');
    expect(nearestExpiry('BANKNIFTY', '2027-01-20', january)).toBe('2027-01-25');
    expect(nearestExpiry('BANKNIFTY', '2027-01-27', january)).toBe('2027-02-23');
    // The weekday changed on 2025-09-01.
    expect(nearestExpiry('NIFTY', '2025-08-29', none)).toBe('2025-09-02');
    expect(nearestExpiry('NIFTY', '2025-08-27', none)).toBe('2025-08-28');
    expect(nearestExpiry('BANKNIFTY', '2024-11-11', none)).toBe('2024-11-13');
  });

  it('lets the PDH/PDL strategy trade BANKNIFTY only on expiry day', () => {
    const strategy = findStrategy('OPENING_RANGE_PREVIOUS_DAY')!;
    const days = (holiday = '') => new Set(Array.from({ length: 31 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`).filter((day) => day !== holiday));
    expect(tradesOn(strategy, 'BANKNIFTY', '2026-12-29', days())).toBe(true);
    expect(tradesOn(strategy, 'BANKNIFTY', '2026-12-28', days())).toBe(false);
    expect(tradesOn(strategy, 'BANKNIFTY', '2026-12-22', days())).toBe(false);
    expect(tradesOn(strategy, 'BANKNIFTY', '2026-12-28', days('2026-12-29'))).toBe(true);
    expect(tradesOn(strategy, 'NIFTY', '2026-12-28', days())).toBe(true);
    expect(tradesOn(strategy, 'SENSEX', '2026-12-28', days())).toBe(true);
    expect(tradesOn(findStrategy('OPENING_RANGE_MIDPOINT')!, 'BANKNIFTY', '2026-12-28', days())).toBe(true);
  });
});

describe('a limit entry with two targets', () => {
  const LIMIT: Setup = { side: 'BUY', entryType: 'LIMIT', entry: 100, stopLoss: 90, target1: 110, target: 120, barTime: at('10:00') };
  const SHORT: Setup = { side: 'SELL', entryType: 'LIMIT', entry: 100, stopLoss: 110, target1: 90, target: 80, barTime: at('10:00') };

  it('waits for the index to come back, also after it ran to the target', () => {
    const result = follow(LIMIT, bar('10:15', 105, 125, 101, 104), bar('10:16', 104, 105, 99, 101), bar('10:17', 101, 111, 101, 108), bar('10:18', 108, 121, 105, 120));
    expect(result).toMatchObject({
      entry: { spot: 100, bar: { time: at('10:16') } }, partial: { spot: 110, bar: { time: at('10:17') } },
      exit: { spot: 120, bar: { time: at('10:18') } }, reason: 'TARGET',
    });
    expect(follow(SHORT, bar('10:15', 95, 101, 94, 96), bar('10:16', 96, 97, 89, 90), bar('10:17', 90, 92, 79, 80))).toMatchObject({ partial: { spot: 90 }, reason: 'TARGET' });
  });

  it('leaves the rest at the entry after the first target', () => {
    const entry = bar('10:15', 105, 106, 100, 104);
    expect(follow(LIMIT, entry, bar('10:16', 104, 112, 103, 111), bar('10:17', 111, 111, 99, 100))).toMatchObject({
      partial: { spot: 110 }, exit: { spot: 100, bar: { time: at('10:17') } }, reason: 'BREAKEVEN',
    });
    // First target and entry in one minute: the stop counts.
    expect(follow(LIMIT, entry, bar('10:16', 104, 121, 99, 120))).toMatchObject({ partial: { spot: 110 }, reason: 'BREAKEVEN' });
  });

  it('loses everything at the stop before the first target, and does not trust a high from before the entry', () => {
    expect(follow(LIMIT, bar('10:15', 105, 115, 89, 100))).toMatchObject({ partial: undefined, reason: 'STOP_LOSS', exit: { spot: 90 } });
    expect(follow(LIMIT, bar('10:15', 105, 125, 100, 104), bar('10:16', 104, 104, 89, 90))).toMatchObject({ partial: undefined, reason: 'STOP_LOSS' });
    expect(follow(LIMIT, bar('10:15', 105, 125, 99, 112), flat('15:15', 112))).toMatchObject({ partial: { spot: 110 }, reason: 'SQUARE_OFF' });
  });

  it('is cancelled at 15:15 when the index never came back', () => {
    expect(follow(LIMIT, flat('10:15', 105), bar('15:15', 105, 105, 95, 100))).toBeNull();
  });
});

describe('finding setups', () => {
  const seen: Bar[][] = [];
  const everyCandle: Strategy = {
    id: 'X', name: 'X', side: 'BUY',
    evaluate(bars) {
      seen.push(bars);
      return { ...BUY, barTime: bars[bars.length - 1].time };
    },
  };

  it('shows the strategy only closed candles of the last 10 days, until 15:15', () => {
    const candle = (time: string, day: string): Bar => ({ ...flat('10:00'), time: at(time, day) });
    const candles = [
      candle('09:15', '2026-05-29'), candle('09:15', '2026-06-01'), candle('14:15', '2026-06-09'),
      ...['09:15', '10:15', '13:15', '14:15', '15:15'].map((time) => candle(time, DAY)),
      candle('09:15', '2026-06-11'),
    ];
    const found = runDay(everyCandle, { slBufferPoints: 0 }, candles, [], 60, DAY, 10);
    // The 14:15 candle closes at 15:15, when nothing new may be opened.
    expect(found.map((row) => row.setup.barTime + 3600)).toEqual([at('10:15'), at('11:15'), at('14:15')]);
    expect(seen[0].map((row) => row.time)).toEqual([at('09:15', '2026-06-01'), at('14:15', '2026-06-09'), at('09:15')]);
    expect(seen[2]).toHaveLength(5);
  });
});

describe('larger candles from minutes', () => {
  it('start at 09:15 and never join two days', () => {
    const next = { ...flat('09:15', 7), time: at('09:15', '2026-06-11') };
    expect(groupMinutes([bar('09:15', 1, 5, 1, 2), bar('09:59', 2, 9, 0, 3), bar('10:15', 3, 4, 3, 4), next], 60)).toEqual([
      bar('09:15', 1, 9, 0, 3), bar('10:15', 3, 4, 3, 4), next,
    ]);
    expect(groupMinutes([flat('09:15'), flat('09:16')], 1)).toHaveLength(2);
  });
});

describe('option price inside a minute', () => {
  const index = bar('10:15', 100, 120, 100, 110);
  const option = bar('10:15', 50, 60, 50, 55);

  it('follows the index for a call and goes against it for a put', () => {
    expect(optionPrice(option, { bar: index, spot: 115, atOpen: false }, 'CE')).toBe(57.5);
    expect(optionPrice(option, { bar: index, spot: 115, atOpen: false }, 'PE')).toBe(52.5);
    expect(optionPrice(option, { bar: index, spot: 100, atOpen: true }, 'PE')).toBe(50);
  });
});

describe('charges and report', () => {
  it('adds brokerage, exchange fees, GST, STT on the sale and stamp duty on the purchase', () => {
    // Bought 6,500, sold 7,800: fees 40 + 14,300 × 0.0356% and 18% GST, STT 11.70, stamp 0.195.
    expect(optionCharges('NIFTY', 6_500, [7_800])).toBe(65.11);
    expect(optionCharges('SENSEX', 6_500, [7_800])).toBeLessThan(65.11);
    // A second sale costs one more order: ₹20 and its GST.
    expect(optionCharges('NIFTY', 6_500, [3_900, 3_900])).toBeCloseTo(88.71, 2);
  });

  it('measures the drawdown in exit order and leaves out trades without a price', () => {
    const trade = (day: string, net?: number): BacktestTrade => ({
      side: 'BUY', entryAt: at('10:00', day), exitAt: at('11:00', day), spotEntry: 1, spotStop: 1, spotTarget: 1, spotAtEntry: 1,
      spotAtExit: 1, exitReason: 'TARGET', optionType: 'CE', strike: 1, quantity: 1, points: 7, ...(net === undefined ? {} : { net, charges: 10 }),
    });
    const { summary, months } = summarize(9, [
      trade('2026-07-01', 50), trade('2026-06-10', 100), trade('2026-06-11', -80), trade('2026-06-12', -40), trade('2026-06-15'),
    ], 2, 'RUPEES');
    expect(summary).toEqual({
      setups: 9, trades: 4, noData: 3, wins: 2, target1Hits: 0, exits: { TARGET: 4 }, winRate: 50, gross: 70, charges: 40, net: 30, profitFactor: 1.25, maxDrawdown: 120,
    });
    expect(months).toEqual([{ month: '2026-06', trades: 3, net: -20 }, { month: '2026-07', trades: 1, net: 50 }]);
    expect(summarize(2, [trade('2026-06-10'), trade('2026-06-11')], 0, 'POINTS').summary).toMatchObject({ trades: 2, noData: 0, net: 14, charges: 0 });
    const guess = (day: string, estimate: number) => ({ ...trade(day), estimate });
    expect(summarize(3, [guess('2026-06-10', 100), guess('2026-06-11', -150), guess('2026-07-01', 20)], 0, 'POINTS')).toMatchObject({
      summary: { net: 21, estimate: -30, estimateDrawdown: 150 }, months: [{ estimate: -50 }, { estimate: 20 }],
    });
    expect(summarize(0, [], 0, 'RUPEES').summary).toMatchObject({ trades: 0, winRate: 0, net: 0, profitFactor: null });
  });
});
