import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Collection } from 'mongodb';
import { Connection } from 'mongoose';

export type LeaseLockDoc = {
  _id: string;
  owner: string;
  /** Fencing token: increases on every acquisition, never on renewal. */
  token: number;
  expiresAt: Date;
  acquiredAt: Date;
};

export type Lease = { key: string; owner: string; token: number };

export const LEASE_COLLECTION = 'leaseLocks';

/**
 * MongoDB lease lock with fencing tokens.
 *
 * - Expiry is evaluated with the database clock (`$$NOW`), so app-server clock skew does not
 *   let two processes hold the same lease.
 * - A holder must renew before `ttlMs` elapses; `renew` fails once another process has taken
 *   over, and callers must stop the guarded work when it does.
 * - Writes guarded by a lease should include the fencing token (see `isCurrent`) so a paused
 *   former owner cannot overwrite state after losing the lease.
 */
@Injectable()
export class LeaseLockService implements OnModuleInit {
  private readonly logger = new Logger(LeaseLockService.name);
  readonly ownerId = `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;

  constructor(@InjectConnection() private readonly connection: Connection) {}

  async onModuleInit() {
    try {
      await this.collection().createIndex({ expiresAt: 1 });
    } catch (error) {
      this.logger.warn(`Lease index creation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Take the lease if it is free, expired, or already ours. Returns null when held by someone else. */
  async tryAcquire(key: string, ttlMs: number): Promise<Lease | null> {
    const ttl = Math.max(1_000, Math.floor(ttlMs));
    // 1. Take over an existing lease that is ours or expired (expiry judged by the DB clock).
    //    MongoDB rejects $expr in upsert predicates, so this step never upserts.
    const taken = await this.collection().findOneAndUpdate(
      {
        _id: key,
        $or: [{ owner: this.ownerId }, { $expr: { $lte: ['$expiresAt', '$$NOW'] } }],
      },
      [
        {
          $set: {
            owner: this.ownerId,
            token: { $add: [{ $ifNull: ['$token', 0] }, 1] },
            expiresAt: { $add: ['$$NOW', ttl] },
            acquiredAt: '$$NOW',
          },
        },
      ],
      { returnDocument: 'after' },
    );
    if (taken) return taken.owner === this.ownerId ? { key, owner: this.ownerId, token: taken.token } : null;

    // 2. No document yet: create it. A duplicate key means another process holds a live lease.
    try {
      const now = Date.now();
      await this.collection().insertOne({
        _id: key,
        owner: this.ownerId,
        token: 1,
        expiresAt: new Date(now + ttl),
        acquiredAt: new Date(now),
      });
      return { key, owner: this.ownerId, token: 1 };
    } catch (error) {
      if (isDuplicateKeyError(error)) return null;
      throw error;
    }
  }

  /** Extend a lease we hold. False means it was lost; stop the guarded work. */
  async renew(lease: Lease, ttlMs: number): Promise<boolean> {
    const ttl = Math.max(1_000, Math.floor(ttlMs));
    const result = await this.collection().updateOne(
      { _id: lease.key, owner: lease.owner, token: lease.token },
      [{ $set: { expiresAt: { $add: ['$$NOW', ttl] } } }],
    );
    return result.matchedCount === 1;
  }

  async release(lease: Lease): Promise<void> {
    await this.collection().updateOne(
      { _id: lease.key, owner: lease.owner, token: lease.token },
      [{ $set: { expiresAt: '$$NOW' } }],
    );
  }

  /** True while `lease` is still the current, unexpired holder. */
  async isCurrent(lease: Lease): Promise<boolean> {
    const doc = await this.collection().findOne({
      _id: lease.key,
      owner: lease.owner,
      token: lease.token,
      $expr: { $gt: ['$expiresAt', '$$NOW'] },
    });
    return Boolean(doc);
  }

  async listByPrefix(prefix: string): Promise<LeaseLockDoc[]> {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return this.collection().find({ _id: { $regex: `^${escaped}` } }).limit(2_000).toArray();
  }

  private collection(): Collection<LeaseLockDoc> {
    return this.connection.collection<LeaseLockDoc>(LEASE_COLLECTION) as unknown as Collection<LeaseLockDoc>;
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;
}
