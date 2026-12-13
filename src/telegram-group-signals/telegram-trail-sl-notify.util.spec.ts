import { formatTgTrailSlPushNotification } from './telegram-trail-sl-notify.util';

describe('formatTgTrailSlPushNotification', () => {
  it('includes dynamic SL prices', () => {
    const out = formatTgTrailSlPushNotification({
      symbol: 'XAUUSD',
      direction: 'BUY',
      nextSl: 4005,
      prevSl: 3980,
      stepPoints: 5,
      ticket: 12345,
    });
    expect(out.body).toContain('4005');
    expect(out.body).toContain('trail zala ahe');
    expect(out.voiceSpeech).toContain('trail zala ahe');
    expect(out.voiceSpeech).toContain('Laksh dya');
  });
});