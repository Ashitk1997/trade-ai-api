import { TerminalQueueFullError, TerminalRequestGate } from './terminal-request-gate';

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

describe('terminal request gate', () => {
  it('runs one terminal in order and lets another terminal proceed', async () => {
    const gate = new TerminalRequestGate({ minIntervalMs: 0, maxPending: 4 });
    const order: string[] = [];
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => { release = resolve; });

    const first = gate.run('terminal-a', async () => {
      order.push('a-start');
      await hold;
      order.push('a-end');
    });
    const second = gate.run('terminal-a', async () => {
      order.push('a-next');
    });
    const other = gate.run('terminal-b', async () => {
      order.push('b');
    });

    await waitUntil(() => order.includes('a-start') && order.includes('b'));
    expect(order).not.toContain('a-next');
    release();
    await Promise.all([first, second, other]);
    expect(order.indexOf('a-end')).toBeLessThan(order.indexOf('a-next'));
    expect(order).toContain('b');
  });

  it('spaces repeated requests for the same terminal', async () => {
    const gate = new TerminalRequestGate({ minIntervalMs: 40, maxPending: 2 });
    const starts: number[] = [];
    await gate.run('terminal-a', async () => { starts.push(Date.now()); });
    await gate.run('terminal-a', async () => { starts.push(Date.now()); });
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(35);
  });

  it('runs multiple requests concurrently when maxConcurrent allows it', async () => {
    const gate = new TerminalRequestGate({ minIntervalMs: 0, maxPending: 8, maxConcurrent: 3 });
    let active = 0;
    let peak = 0;
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const task = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await hold;
      active -= 1;
    };
    const runs = [gate.run('terminal-a', task), gate.run('terminal-a', task), gate.run('terminal-a', task)];
    await waitUntil(() => peak >= 2);
    expect(peak).toBeGreaterThanOrEqual(2);
    release();
    await Promise.all(runs);
  });

  it('rejects a request when the terminal queue is full', async () => {
    const gate = new TerminalRequestGate({ minIntervalMs: 0, maxPending: 1, waitTimeoutMs: 0 });
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const running = gate.run('terminal-a', () => hold);
    const queued = gate.run('terminal-a', async () => 'queued');
    await expect(gate.run('terminal-a', async () => 'overflow')).rejects.toBeInstanceOf(TerminalQueueFullError);
    release();
    await running;
    await expect(queued).resolves.toBe('queued');
  });
});
