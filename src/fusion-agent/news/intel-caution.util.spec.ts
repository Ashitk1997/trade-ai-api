import {
  computeIntelCautionBands,
  directionLeanFromSentiment,
  eventRiskFromCalendar,
  tradeCautionMode,
  weightedNewsSentiment,
} from './intel-caution.util';

describe('intel-caution.util', () => {
  it('weights fresh high-impact headlines more', () => {
    const avg = weightedNewsSentiment([
      { sentiment: -15, impactScore: 44, minutesAgo: 10 },
      { sentiment: -15, impactScore: 18, minutesAgo: 50 },
    ]);
    expect(avg).toBeLessThan(-10);
  });

  it('flags extreme risk when high impact is imminent', () => {
    expect(
      eventRiskFromCalendar([
        { title: 'SNB', impact: 'High', eventAt: new Date(), minutesUntil: 8 },
      ]),
    ).toBe('extreme');
  });

  it('maps sentiment to direction lean', () => {
    expect(directionLeanFromSentiment(-12)).toBe('SELL');
    expect(directionLeanFromSentiment(12)).toBe('BUY');
    expect(directionLeanFromSentiment(0)).toBe('NEUTRAL');
  });

  it('widens ATR band under extreme risk', () => {
    const normal = computeIntelCautionBands(2650, 8, 'normal');
    const extreme = computeIntelCautionBands(2650, 8, 'extreme');
    expect(extreme.rangeHigh - extreme.rangeLow).toBeGreaterThan(normal.rangeHigh - normal.rangeLow);
  });

  it('suggests wait during extreme events', () => {
    expect(tradeCautionMode('extreme', 'SELL')).toBe('wait');
    expect(tradeCautionMode('elevated', 'NEUTRAL')).toBe('wait');
    expect(tradeCautionMode('normal', 'SELL')).toBe('trade_ok');
  });
});