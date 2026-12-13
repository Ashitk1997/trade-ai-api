import axios from 'axios';
import { SocialSentimentService } from './social-sentiment.service';

jest.mock('axios', () => ({ __esModule: true, default: { get: jest.fn() } }));
const get = axios.get as jest.Mock;

describe('SocialSentimentService', () => {
  beforeEach(() => get.mockReset());

  it('reuses a fresh Fear & Greed value instead of calling again', async () => {
    get.mockResolvedValue({ data: { data: [{ value: '70', value_classification: 'Greed' }] } });
    const svc = new SocialSentimentService();
    expect((await svc.scoreForSymbol('BTCUSD')).score).toBe(20);
    expect((await svc.scoreForSymbol('BTCUSD')).score).toBe(20);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('falls back to the last good value when the API times out', async () => {
    const svc = new SocialSentimentService();
    get.mockResolvedValueOnce({ data: { data: [{ value: '30', value_classification: 'Fear' }] } });
    await svc.scoreForSymbol('BTCUSD');
    (svc as unknown as { last: { at: number } }).last.at -= 2 * 60 * 60 * 1000; // stale but within a day
    get.mockRejectedValueOnce(new Error('timeout of 10000ms exceeded'));
    const r = await svc.scoreForSymbol('BTCUSD');
    expect(r.score).toBe(-20);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('returns neutral with no value at all, and skips non-BTC symbols', async () => {
    get.mockRejectedValue(new Error('timeout'));
    const svc = new SocialSentimentService();
    expect(await svc.scoreForSymbol('BTCUSD')).toEqual({ score: 0, detail: 'F&G fetch failed' });
    expect((await svc.scoreForSymbol('XAUUSD')).score).toBe(0);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
