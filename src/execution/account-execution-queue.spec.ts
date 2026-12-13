import { AccountExecutionQueue } from './account-execution-queue';

function waitUntil(read: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (read()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > 1000) {
        clearInterval(timer);
        reject(new Error('timed out'));
      }
    }, 5);
  });
}

describe('account execution queue', () => {
  it('runs one account in order and lets another account proceed', async () => {
    const queue = new AccountExecutionQueue();
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });

    const first = queue.enqueue('account-a', async () => {
      order.push('a-start');
      await gate;
      order.push('a-end');
    });
    const second = queue.enqueue('account-a', async () => {
      order.push('a-next');
    });
    const other = queue.enqueue('account-b', async () => {
      order.push('b');
    });

    await waitUntil(() => order.includes('a-start') && order.includes('b'));
    expect(order).not.toContain('a-next');
    release();
    await Promise.all([first, second, other]);
    expect(order.indexOf('a-end')).toBeLessThan(order.indexOf('a-next'));
    expect(order).toContain('b');
  });
});
