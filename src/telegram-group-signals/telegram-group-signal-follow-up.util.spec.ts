import {
  isSignalFollowUpMessage,
  parseFollowUpDirection,
} from './telegram-group-signal-follow-up.util';

describe('telegram signal follow-up', () => {
  it('detects again same level replies', () => {
    expect(isSignalFollowUpMessage('BUY again same level')).toBe(true);
    expect(isSignalFollowUpMessage('SELL again at same level')).toBe(true);
    expect(isSignalFollowUpMessage('BUY/SELL again same level')).toBe(true);
    expect(isSignalFollowUpMessage('#XAUUSD BUY 3865\nTP1 3910\nSL 3855')).toBe(false);
  });

  it('parses side override from follow-up text', () => {
    expect(parseFollowUpDirection('BUY again same level')).toBe('BUY');
    expect(parseFollowUpDirection('SELL again same level')).toBe('SELL');
    expect(parseFollowUpDirection('BUY/SELL again same level')).toBeUndefined();
  });
});