import { Injectable } from '@nestjs/common';

type Row = { at: number; value: unknown };

@Injectable()
export class TerminalReadCacheService {
  private readonly store = new Map<string, Row>();
  private readonly inflight = new Map<string, Promise<unknown>>();

  async getOrLoad<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const hit = this.store.get(key);
    const now = Date.now();
    if (hit && now - hit.at < ttlMs) return hit.value as T;
    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<T>;
    const load = loader()
      .then((value) => {
        this.store.set(key, { at: Date.now(), value });
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, load);
    return load;
  }

  /** Stale OK when MetaRPC throttles — keeps web/mobile UI responsive. */
  peek<T>(key: string, maxStaleMs: number): T | undefined {
    const hit = this.store.get(key);
    if (!hit || Date.now() - hit.at > maxStaleMs) return undefined;
    return hit.value as T;
  }

  invalidate(prefix: string) {
    for (const key of [...this.store.keys()]) {
      if (key.startsWith(prefix)) this.store.delete(key);
    }
  }
}