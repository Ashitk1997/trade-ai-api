import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

type Clip = { buf: Buffer; expiresAt: number };

@Injectable()
export class PushVoiceCacheService {
  private readonly clips = new Map<string, Clip>();
  private readonly ttlMs = 20 * 60 * 1000;

  put(mp3: Buffer): string {
    this.prune();
    const id = randomUUID();
    this.clips.set(id, { buf: mp3, expiresAt: Date.now() + this.ttlMs });
    return id;
  }

  get(id: string): Buffer | null {
    const row = this.clips.get(id);
    if (!row || row.expiresAt < Date.now()) {
      this.clips.delete(id);
      return null;
    }
    return row.buf;
  }

  private prune(): void {
    const now = Date.now();
    for (const [id, row] of this.clips) {
      if (row.expiresAt < now) this.clips.delete(id);
    }
  }
}