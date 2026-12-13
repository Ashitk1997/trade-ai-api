import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { parseEnvBool } from '../config/parse-env-bool';
import { Lease, LeaseLockService } from '../modules/platform/lease-lock.service';
import { ProcessRolesService } from '../modules/platform/platform.module';
import { paged } from '../modules/platform/pagination.dto';
import { PushNotificationService } from '../notifications/push-notification.service';
import {
  TelegramOrderIntent,
  TelegramOrderIntentDocument,
  TelegramOrderIntentState,
} from './schemas/telegram-order-intent.schema';
import {
  INTENT_RECONCILE_MIN_AGE_MS,
  OPEN_INTENT_STATES,
  buildIntentKey,
  decideIntentReconcile,
  isDuplicateKeyError,
} from './telegram-order-intent.util';

const RECONCILE_INTERVAL_MS = 60_000;
const RECONCILE_BATCH = 50;
const LEASE_KEY = 'telegram-order-intents:reconciler';

export type BeginIntentInput = {
  ownerId: string;
  accountId: string;
  groupId: string;
  messageId: number;
  leg: 'signal' | 'smart';
  occurrence: number;
  comment: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  orderType?: string;
};

export type BeginIntentResult =
  | { status: 'started'; id: string }
  | { status: 'duplicate' }
  | { status: 'error'; message: string };

/**
 * Durable record of every automated Telegram order, written BEFORE /OrderSend (TELEGRAM_ORDER_INTENTS).
 *
 * - The unique intent key means the same signal can never send twice to the same account leg,
 *   even if a message is processed twice or by two processes.
 * - If the process dies between sending and saving, the intent stays `sending`; the reconciler
 *   later looks the order up in broker state by its comment. It never sends or closes anything.
 */
@Injectable()
export class TelegramOrderIntentService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramOrderIntentService.name);
  private timer?: NodeJS.Timeout;
  private lease?: Lease;
  private running = false;

  constructor(
    @InjectModel(TelegramOrderIntent.name) private readonly intents: Model<TelegramOrderIntent>,
    private readonly brokers: BrokerAccountService,
    private readonly push: PushNotificationService,
    private readonly config: ConfigService,
    @Optional() private readonly roles?: ProcessRolesService,
    @Optional() private readonly locks?: LeaseLockService,
  ) {}

  enabled(): boolean {
    return parseEnvBool(this.config.get<string>('TELEGRAM_ORDER_INTENTS'), false);
  }

  onModuleInit() {
    if (!this.enabled()) return;
    if (this.roles && !this.roles.has('execution-worker')) return;
    this.timer = setInterval(() => void this.reconcileOnce(), RECONCILE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.lease && this.locks) void this.locks.release(this.lease).catch(() => undefined);
  }

  /** Persist the intent. `duplicate` means this exact order was already attempted: do not send. */
  async begin(input: BeginIntentInput): Promise<BeginIntentResult> {
    try {
      const doc = await this.intents.create({
        intentKey: buildIntentKey(input),
        ownerId: new Types.ObjectId(input.ownerId),
        accountId: new Types.ObjectId(input.accountId),
        groupId: input.groupId,
        messageId: input.messageId,
        leg: input.leg,
        comment: input.comment,
        symbol: input.symbol,
        side: input.side,
        volume: input.volume,
        orderType: input.orderType,
        state: 'sending',
      });
      return { status: 'started', id: String(doc._id) };
    } catch (error) {
      if (isDuplicateKeyError(error)) return { status: 'duplicate' };
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Could not record order intent: ${message.slice(0, 200)}`);
      return { status: 'error', message };
    }
  }

  /**
   * Record the outcome. Never throws: the order has already been sent (or refused), and a failed
   * bookkeeping write must not turn into an error that someone retries. A leftover `sending`
   * intent is picked up by the reconciler.
   */
  async settle(
    id: string,
    outcome:
      | { state: 'placed' | 'recovered'; ticket: number; pending: boolean }
      | { state: 'failed' | 'unknown'; error: string },
  ): Promise<void> {
    try {
      const set: Record<string, unknown> = { state: outcome.state };
      if ('ticket' in outcome) {
        set.ticket = outcome.ticket;
        set.pending = outcome.pending;
        set.resolvedAt = new Date();
      } else {
        set.error = outcome.error.slice(0, 300);
        if (outcome.state === 'failed') set.resolvedAt = new Date();
      }
      await this.intents.updateOne({ _id: id, state: 'sending' }, { $set: set }).exec();
    } catch (error) {
      this.logger.error(
        `Could not settle order intent ${id} as ${outcome.state}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** One reconciler pass. Only the lease holder works; returns how many intents changed state. */
  async reconcileOnce(now = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      if (this.locks) {
        this.lease = (this.lease && (await this.locks.renew(this.lease, RECONCILE_INTERVAL_MS * 3)))
          ? this.lease
          : (await this.locks.tryAcquire(LEASE_KEY, RECONCILE_INTERVAL_MS * 3)) ?? undefined;
        if (!this.lease) return 0;
      }
      const due = await this.intents
        .find({
          state: { $in: OPEN_INTENT_STATES },
          createdAt: { $lte: new Date(now.getTime() - INTENT_RECONCILE_MIN_AGE_MS) },
        })
        .sort({ createdAt: 1 })
        .limit(RECONCILE_BATCH)
        .exec();
      let changed = 0;
      for (const intent of due) {
        if (await this.reconcileIntent(intent, now)) changed += 1;
      }
      return changed;
    } catch (error) {
      this.logger.warn(`Order intent reconcile pass failed: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async reconcileIntent(intent: TelegramOrderIntentDocument, now: Date): Promise<boolean> {
    const ownerId = String(intent.ownerId);
    const accountId = String(intent.accountId);
    // Tickets already attributed to sibling intents of the same signal on this account.
    const siblings = await this.intents
      .find({ accountId: intent.accountId, comment: intent.comment, _id: { $ne: intent._id }, ticket: { $exists: true } })
      .select('ticket')
      .lean()
      .exec();
    const lookup = await this.brokers.lookupOrderByComment(ownerId, accountId, {
      comment: intent.comment,
      symbol: intent.symbol,
      side: intent.side,
      volume: intent.volume,
      excludeTickets: siblings.map((row) => row.ticket).filter((t): t is number => typeof t === 'number'),
    });
    const ageMs = now.getTime() - (intent.createdAt ?? now).getTime();
    const decision = decideIntentReconcile(ageMs, lookup);

    const from = intent.state as TelegramOrderIntentState;
    const base = { $inc: { reconcileAttempts: 1 }, $set: { lastReconciledAt: now } as Record<string, unknown> };
    if (decision.action === 'wait') {
      await this.intents.updateOne({ _id: intent._id, state: from }, base).exec();
      return false;
    }
    if (decision.action === 'recovered') {
      Object.assign(base.$set, { state: 'recovered', ticket: decision.ticket, pending: decision.pending, resolvedAt: now });
    } else if (decision.action === 'not_found') {
      Object.assign(base.$set, { state: 'not_found', resolvedAt: now });
    } else {
      Object.assign(base.$set, { state: 'unresolved', error: decision.reason.slice(0, 300), resolvedAt: now });
    }
    // Conditional on the state we read, so a concurrent settle() wins and nothing is overwritten.
    const result = await this.intents.updateOne({ _id: intent._id, state: from }, base).exec();
    if (result.modifiedCount !== 1) return false;
    this.notify(intent, decision);
    return true;
  }

  private notify(
    intent: TelegramOrderIntentDocument,
    decision: Exclude<ReturnType<typeof decideIntentReconcile>, { action: 'wait' }>,
  ) {
    const what = `${intent.symbol} ${intent.side} ${intent.volume} (signal ${intent.messageId})`;
    const body = decision.action === 'recovered'
      ? `The broker has this order as ticket ${decision.ticket}. It was not recorded on the signal, so trailing SL and profit protect do not manage it. Check it in MT5.`
      : decision.action === 'not_found'
        ? 'No matching open position or pending order was found. It was not resent. If it filled and closed already, check the MT5 history.'
        : `${decision.reason} Check MT5 before acting. Nothing was resent.`;
    this.logger.warn(`Order intent ${String(intent._id)} ${decision.action}: ${what}`);
    this.push.notifyOwner(String(intent.ownerId), {
      title: decision.action === 'recovered' ? `TG order found · ${what}` : `TG order needs a check · ${what}`,
      body,
      kind: decision.action === 'recovered' ? 'warn' : 'error',
      source: 'telegram-signal',
      href: '/telegram-group-signals',
      dedupKey: `tg:intent:${String(intent._id)}:${decision.action}`,
    });
  }

  async listForOwner(ownerId: string, page: number, limit: number, skip: number) {
    const filter = { ownerId: new Types.ObjectId(ownerId) };
    const [rows, total] = await Promise.all([
      this.intents.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean().exec(),
      this.intents.countDocuments(filter).exec(),
    ]);
    return paged(
      rows.map((row) => ({
        id: String(row._id),
        accountId: String(row.accountId),
        groupId: row.groupId,
        messageId: row.messageId,
        leg: row.leg,
        symbol: row.symbol,
        side: row.side,
        volume: row.volume,
        orderType: row.orderType ?? null,
        state: row.state,
        ticket: row.ticket ?? null,
        pending: row.pending ?? null,
        error: row.error ?? null,
        createdAt: row.createdAt,
        resolvedAt: row.resolvedAt ?? null,
      })),
      total,
      page,
      limit,
    );
  }
}
