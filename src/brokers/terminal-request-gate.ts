export class TerminalQueueFullError extends Error {
  constructor(terminalId: string) {
    super(`Terminal ${terminalId} already has queued MetaRPC requests.`);
    this.name = 'TerminalQueueFullError';
  }
}

export type TerminalGateOptions = {
  minIntervalMs: number;
  maxPending: number;
  /** How many MetaRPC calls may be in flight on this lane (PriceHistory uses a dedicated lane with a higher value). */
  maxConcurrent?: number;
  /** When the queue is full, wait up to this long instead of failing immediately. */
  waitTimeoutMs?: number;
};

type Lane = {
  active: number;
  lastStartedAt: number;
  pausedUntil: number;
  timer?: ReturnType<typeof setTimeout>;
  pending: Array<() => void>;
};

type ResolvedTerminalGateOptions = {
  minIntervalMs: number;
  maxPending: number;
  maxConcurrent: number;
  waitTimeoutMs: number;
};

const DEFAULT_OPTIONS: ResolvedTerminalGateOptions = {
  minIntervalMs: 320,
  maxPending: 32,
  maxConcurrent: 1,
  waitTimeoutMs: 60_000,
};

export class TerminalRequestGate {
  private readonly lanes = new Map<string, Lane>();

  private readonly resolved: ResolvedTerminalGateOptions;

  constructor(options: TerminalGateOptions = DEFAULT_OPTIONS) {
    this.resolved = {
      minIntervalMs: options.minIntervalMs ?? DEFAULT_OPTIONS.minIntervalMs,
      maxPending: options.maxPending ?? DEFAULT_OPTIONS.maxPending,
      maxConcurrent: Math.max(1, options.maxConcurrent ?? DEFAULT_OPTIONS.maxConcurrent),
      waitTimeoutMs: options.waitTimeoutMs ?? DEFAULT_OPTIONS.waitTimeoutMs,
    };
  }

  run<T>(terminalId: string, task: () => Promise<T>): Promise<T> {
    const key = terminalId.trim();
    if (!key) return task();
    return this.enqueue(key, task, Date.now());
  }

  /** MetaRPC TERMINAL_RATE_LIMIT_EXCEEDED — pause outbound calls on this terminal. */
  pauseUntil(terminalId: string, untilMs: number) {
    const key = terminalId.trim();
    if (!key) return;
    const lane = this.lane(key);
    lane.pausedUntil = Math.max(lane.pausedUntil, untilMs);
  }

  private enqueue<T>(key: string, task: () => Promise<T>, waitStartedAt: number): Promise<T> {
    const lane = this.lane(key);
    if (lane.pending.length >= this.resolved.maxPending) {
      const waited = Date.now() - waitStartedAt;
      if (waited >= this.resolved.waitTimeoutMs) {
        return Promise.reject(new TerminalQueueFullError(key));
      }
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.enqueue(key, task, waitStartedAt).then(resolve, reject);
        }, 25);
        timer.unref?.();
      });
    }
    return new Promise<T>((resolve, reject) => {
      lane.pending.push(() => {
        lane.active += 1;
        task().then(resolve, reject).finally(() => {
          lane.active = Math.max(0, lane.active - 1);
          this.pump(key);
        });
      });
      this.pump(key);
    });
  }

  private lane(key: string): Lane {
    const existing = this.lanes.get(key);
    if (existing) return existing;
    const created: Lane = { active: 0, lastStartedAt: 0, pausedUntil: 0, pending: [] };
    this.lanes.set(key, created);
    return created;
  }

  private pump(key: string) {
    const lane = this.lanes.get(key);
    if (!lane || lane.timer || lane.pending.length === 0) return;
    if (lane.active >= this.resolved.maxConcurrent) return;
    const pauseWait = lane.pausedUntil - Date.now();
    if (pauseWait > 0) {
      if (!lane.timer) {
        lane.timer = setTimeout(() => {
          lane.timer = undefined;
          this.pump(key);
        }, Math.min(pauseWait, 5_000));
        lane.timer.unref?.();
      }
      return;
    }
    const next = lane.pending.shift();
    if (!next) return;
    const wait = Math.max(0, this.resolved.minIntervalMs - (Date.now() - lane.lastStartedAt));
    const start = () => {
      lane.timer = undefined;
      lane.lastStartedAt = Date.now();
      next();
      this.pump(key);
    };
    if (wait === 0) {
      start();
      return;
    }
    lane.timer = setTimeout(start, wait);
    lane.timer.unref?.();
  }
}
