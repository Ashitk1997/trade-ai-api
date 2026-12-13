import { evaluateFundamental } from './news-fundamental-rules';

describe('evaluateFundamental', () => {
  const base = {
    importance: 'HIGH' as const,
    previous: '3.0',
  };

  it('CPI above forecast → bearish gold', () => {
    const r = evaluateFundamental({
      ...base,
      event: 'CPI (YoY)',
      actual: '3.5',
      forecast: '3.2',
    });
    expect(r.goldDirection).toBe('GOLD_BEARISH');
    expect(r.confirmedPostRelease).toBe(true);
  });

  it('CPI below forecast → bullish gold', () => {
    const r = evaluateFundamental({
      ...base,
      event: 'CPI MoM',
      actual: '0.1',
      forecast: '0.3',
    });
    expect(r.goldDirection).toBe('GOLD_BULLISH');
  });

  it('NFP stronger than forecast → bearish gold', () => {
    const r = evaluateFundamental({
      ...base,
      event: 'Non-Farm Payrolls',
      actual: '250',
      forecast: '180',
    });
    expect(r.goldDirection).toBe('GOLD_BEARISH');
  });

  it('unemployment higher than forecast → bullish gold (inverse)', () => {
    const r = evaluateFundamental({
      ...base,
      event: 'Unemployment Rate',
      actual: '4.2',
      forecast: '4.0',
    });
    expect(r.goldDirection).toBe('GOLD_BULLISH');
  });

  it('FOMC without text → neutral', () => {
    const r = evaluateFundamental({
      ...base,
      event: 'FOMC Interest Rate Decision',
      actual: '5.25',
      forecast: '5.25',
    });
    expect(r.goldDirection).toBe('GOLD_NEUTRAL');
    expect(r.surpriseAvailable).toBe(false);
  });

  it('FOMC with hawkish tone → bearish gold', () => {
    const r = evaluateFundamental({
      ...base,
      event: 'FOMC Interest Rate Decision',
      actual: null,
      forecast: null,
      fomcTone: 'HAWKISH',
      fomcToneNote: 'Test',
    });
    expect(r.goldDirection).toBe('GOLD_BEARISH');
  });

  it('missing actual → no confirmed post-release', () => {
    const r = evaluateFundamental({
      ...base,
      event: 'CPI',
      actual: null,
      forecast: '0.3',
    });
    expect(r.confirmedPostRelease).toBe(false);
    expect(r.surpriseAvailable).toBe(false);
  });
});