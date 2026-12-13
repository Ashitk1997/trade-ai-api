import { MAX_STORED_RESULT_BYTES, positiveInt, staleJobAction, storableResult, withTimeout } from './backtest-job.util';

describe('backtest job helpers', () => {
  it('stores a normal report in full', () => {
    const out = storableResult({ summary: { trades: 3 }, trades: [1, 2, 3] });
    expect(out.truncated).toBe(false);
    expect(out.result).toEqual({ summary: { trades: 3 }, trades: [1, 2, 3] });
  });

  it('keeps only the summary of a report too large for MongoDB', () => {
    const huge = { summary: { trades: 1 }, blob: 'x'.repeat(MAX_STORED_RESULT_BYTES + 10) };
    const out = storableResult(huge);
    expect(out.truncated).toBe(true);
    expect(out.result).toBeUndefined();
    expect(out.summary).toEqual({ trades: 1 });
    expect(out.bytes).toBeGreaterThan(MAX_STORED_RESULT_BYTES);
  });

  it('requeues a dead run once, then fails it', () => {
    expect(staleJobAction(1)).toBe('requeue');
    expect(staleJobAction(2)).toBe('fail');
  });

  it('parses positive integers with a cap', () => {
    expect(positiveInt(undefined, 1)).toBe(1);
    expect(positiveInt('3', 1, 4)).toBe(3);
    expect(positiveInt('9', 1, 4)).toBe(4);
    expect(positiveInt('0', 2)).toBe(2);
  });

  it('times out slow work', async () => {
    await expect(withTimeout(new Promise(() => undefined), 10, 'slow')).rejects.toThrow('slow');
    await expect(withTimeout(Promise.resolve(5), 1000, 'slow')).resolves.toBe(5);
  });
});
