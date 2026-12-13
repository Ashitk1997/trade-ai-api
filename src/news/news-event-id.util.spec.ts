import { buildEconomicEventId } from './news-event-id.util';

describe('buildEconomicEventId', () => {
  it('is stable for the same inputs', () => {
    const a = buildEconomicEventId({
      source: 'fmp',
      country: 'US',
      event: 'CPI',
      dateUtcIso: '2024-01-01T12:30:00.000Z',
    });
    const b = buildEconomicEventId({
      source: 'fmp',
      country: 'US',
      event: 'CPI',
      dateUtcIso: '2024-01-01T12:30:00.000Z',
    });
    expect(a).toBe(b);
    expect(a.length).toBe(32);
  });
});