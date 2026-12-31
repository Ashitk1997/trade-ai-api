import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import { usdInrRate } from './usd-inr';

const yahoo = (price: unknown) => ({ chart: { result: [{ meta: { regularMarketPrice: price } }] } });
const answer = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => body }) as Response;

describe('usdInrRate', () => {
  it('has no rate at first, then keeps, renews and falls back', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    let now = 1_000_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const http = jest.spyOn(globalThis, 'fetch');

    // No source answers: no made-up rate, and no new try at once.
    http.mockRejectedValue(new Error('offline'));
    expect(await usdInrRate()).toBeUndefined();
    expect(http).toHaveBeenCalledTimes(3);
    expect(await usdInrRate()).toBeUndefined();
    expect(http).toHaveBeenCalledTimes(3);

    // Requests at the same time share one load; the rate is kept for an hour.
    now += 5 * 60_000;
    http.mockReset().mockResolvedValue(answer(yahoo(93.5789)));
    expect(await Promise.all([usdInrRate(), usdInrRate()])).toEqual([93.58, 93.58]);
    now += 59 * 60_000;
    expect(await usdInrRate()).toBe(93.58);
    expect(http).toHaveBeenCalledTimes(1);

    // An unusable first answer: the next source.
    now += 60_000;
    http.mockReset().mockResolvedValueOnce(answer(yahoo(0))).mockResolvedValueOnce(answer({ rates: { INR: 94.1 } }));
    expect(await usdInrRate()).toBe(94.1);

    // All fail later: the last known rate.
    now += 60 * 60_000;
    http.mockReset().mockResolvedValue(answer({}, false));
    expect(await usdInrRate()).toBe(94.1);
    jest.restoreAllMocks();
  });
});
