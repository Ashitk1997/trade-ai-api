import { classifyNewsEventType } from './news-event-patterns';

describe('classifyNewsEventType', () => {
  it('maps CPI and NFP', () => {
    expect(classifyNewsEventType('CPI (YoY)')).toBe('CPI');
    expect(classifyNewsEventType('Non-Farm Payrolls')).toBe('NFP');
  });

  it('maps FOMC and Powell', () => {
    expect(classifyNewsEventType('FOMC Interest Rate Decision')).toBe('FOMC');
    expect(classifyNewsEventType('Fed Chair Powell Speech')).toBe('FOMC');
  });
});