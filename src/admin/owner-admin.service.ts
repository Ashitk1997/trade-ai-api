import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { BillingPlanService } from '../billing/billing-plan.service';
import { BillingService } from '../billing/billing.service';
import { InvoiceService } from '../billing/invoice.service';
import { PLAN_FEATURES } from '../billing/plan-features';
import { CompanyBillingService } from '../modules/company-billing/company-billing.service';
import { paged } from '../modules/platform/pagination.dto';
import { AdminAudit } from './admin-audit.schema';
import type {
  OwnerCreatePlanDto,
  OwnerCustomersQueryDto,
  OwnerGrantAddonDto,
  OwnerPlanFieldsDto,
  OwnerUpdateSubscriptionDto,
} from './owner-admin.dto';
import { normalizePhone } from '../users/phone.util';

const DAY_MS = 86_400_000;
const INTENTS_NEEDING_CHECK = ['unknown', 'not_found', 'unresolved'];

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** First day of the month (UTC) `offset` months from the current one. */
function monthStart(offset = 0, now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
}

/**
 * Product-owner (super admin) views: business overview, customers, plans, add-ons, operations.
 * Reads go straight to the collections; every write goes through BillingService / BillingPlanService
 * and is recorded in admin_audit_logs. Nothing here places, closes or modifies a trade.
 */
@Injectable()
export class OwnerAdminService {
  private readonly logger = new Logger(OwnerAdminService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(AdminAudit.name) private readonly auditLogs: Model<AdminAudit>,
    private readonly billing: BillingService,
    private readonly plans: BillingPlanService,
    private readonly companyBilling: CompanyBillingService,
    private readonly invoices: InvoiceService,
  ) {}

  private col(name: string) {
    return this.connection.collection(name);
  }

  // ── Overview ──────────────────────────────────────────────────────────

  async overview() {
    const now = new Date();
    const in7Days = new Date(now.getTime() + 7 * DAY_MS);
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const [
      customers,
      suspended,
      byStatus,
      byPlan,
      revenueThis,
      revenueLast,
      pendingPayments,
      expiringSoon,
      terminalsByStatus,
      autoTradeOn,
      telegramConnected,
      telegramAutoTradeOn,
      intentsNeedingCheck,
      signalsFailed24h,
      tradingErrors24h,
    ] = await Promise.all([
      this.col('users').countDocuments({ role: { $ne: 'super_admin' } }),
      this.col('users').countDocuments({ suspended: true }),
      this.col('subscriptions').aggregate<{ _id: string; n: number }>([{ $group: { _id: '$status', n: { $sum: 1 } } }]).toArray(),
      this.col('subscriptions').aggregate<{ _id: string; n: number }>([{ $group: { _id: '$planId', n: { $sum: 1 } } }]).toArray(),
      this.revenue(monthStart(0, now), monthStart(1, now)),
      this.revenue(monthStart(-1, now), monthStart(0, now)),
      this.col('payment_requests').countDocuments({ status: 'pending' }),
      this.expiring(now, in7Days, 20),
      this.col('terminalSessions').aggregate<{ _id: string; n: number }>([{ $group: { _id: '$connectionStatus', n: { $sum: 1 } } }]).toArray(),
      this.col('autoTradeSessions').countDocuments({ enabled: true }),
      this.col('telegram_user_links').countDocuments({ status: 'connected' }),
      this.col('telegram_user_links').countDocuments({ status: 'connected', autoTradeEnabled: true }),
      this.col('telegramOrderIntents').countDocuments({ state: { $in: INTENTS_NEEDING_CHECK } }),
      this.col('telegram_ingested_signals').countDocuments({ tradeExecutionError: { $exists: true, $nin: [null, ''] }, updatedAt: { $gte: dayAgo } }),
      this.col('tradingAuditLogs').countDocuments({ outcome: 'error', createdAt: { $gte: dayAgo } }),
    ]);

    let mrpc: Record<string, unknown> | null = null;
    try {
      const usage = await this.companyBilling.usage(undefined, 'customer');
      mrpc = {
        month: usage.month,
        currency: usage.currency,
        totalConnectedHours: usage.totalConnectedHours,
        totalEstimatedCost: usage.totalEstimatedCost,
        ratePerTerminalHour: usage.ratePerTerminalHour,
      };
    } catch (error) {
      this.logger.warn(`MRPC usage unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }

    const toMap = (rows: Array<{ _id: string; n: number }>) => Object.fromEntries(rows.map((r) => [r._id ?? 'none', r.n]));
    const terminals = toMap(terminalsByStatus);
    const memory = process.memoryUsage();
    return {
      generatedAt: now,
      customers: {
        total: customers,
        suspended,
        byStatus: toMap(byStatus),
        byPlan: toMap(byPlan),
      },
      revenue: {
        source: 'manual UPI (approved payment requests)',
        currency: 'INR',
        thisMonth: revenueThis,
        lastMonth: revenueLast,
        pendingRequests: pendingPayments,
      },
      mrpc,
      live: {
        terminals,
        autoTradeSessionsOn: autoTradeOn,
        telegramConnected,
        telegramAutoTradeOn,
      },
      attention: {
        orderIntentsNeedingCheck: intentsNeedingCheck,
        terminalsInError: terminals.error ?? 0,
        pendingPayments,
        expiringIn7Days: expiringSoon.length,
        expiring: expiringSoon,
        telegramSignalsFailed24h: signalsFailed24h,
        tradingActionErrors24h: tradingErrors24h,
      },
      server: {
        pid: process.pid,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: { rss: Math.round(memory.rss / 1048576), heapUsed: Math.round(memory.heapUsed / 1048576) },
      },
    };
  }

  private async revenue(from: Date, to: Date) {
    const [row] = await this.col('payment_requests')
      .aggregate<{ amountInr: number; count: number }>([
        { $match: { status: 'approved', reviewedAt: { $gte: from, $lt: to } } },
        { $group: { _id: null, amountInr: { $sum: '$amountInr' }, count: { $sum: 1 } } },
      ])
      .toArray();
    return {
      from,
      to,
      amountInr: row?.amountInr ?? 0,
      payments: row?.count ?? 0,
    };
  }

  /** Calendar-month plans and add-ons ending between now and `until`. */
  private async expiring(now: Date, until: Date, limit: number) {
    const [plans, addons] = await Promise.all([
      this.col('subscriptions')
        .find({ status: 'active', currentPeriodEnd: { $gte: now, $lte: until } }, { projection: { userId: 1, planId: 1, currentPeriodEnd: 1 } })
        .sort({ currentPeriodEnd: 1 })
        .limit(limit)
        .toArray(),
      this.col('subscriptions')
        .aggregate<{ userId: Types.ObjectId; addon: { planId: string; currentPeriodEnd: Date; source: string } }>([
          { $match: { 'addons.currentPeriodEnd': { $gte: now, $lte: until } } },
          { $unwind: '$addons' },
          { $match: { 'addons.currentPeriodEnd': { $gte: now, $lte: until }, 'addons.source': { $ne: 'trial' } } },
          { $project: { userId: 1, addon: '$addons' } },
          { $sort: { 'addon.currentPeriodEnd': 1 } },
          { $limit: limit },
        ])
        .toArray(),
    ]);
    const ids = [...plans.map((p) => p.userId), ...addons.map((a) => a.userId)];
    const emails = await this.emailsById(ids);
    return [
      ...plans.map((p) => ({ customerId: String(p.userId), email: emails.get(String(p.userId)) ?? null, kind: 'plan', planId: p.planId, endsAt: p.currentPeriodEnd })),
      ...addons.map((a) => ({ customerId: String(a.userId), email: emails.get(String(a.userId)) ?? null, kind: 'addon', planId: a.addon.planId, endsAt: a.addon.currentPeriodEnd })),
    ].sort((a, b) => new Date(a.endsAt).getTime() - new Date(b.endsAt).getTime()).slice(0, limit);
  }

  private async emailsById(ids: Array<Types.ObjectId | string>) {
    if (ids.length === 0) return new Map<string, string>();
    const users = await this.col('users')
      .find({ _id: { $in: [...new Set(ids.map(String))].map((id) => new Types.ObjectId(id)) } }, { projection: { email: 1, phone: 1 } })
      .toArray();
    return new Map(users.map((u) => [String(u._id), (u.email || u.phone || '') as string]));
  }

  // ── Customers ─────────────────────────────────────────────────────────

  async listCustomers(query: OwnerCustomersQueryDto, page: number, limit: number, skip: number) {
    const userFilter: Record<string, unknown> = {};
    if (query.search?.trim()) {
      const term = query.search.trim();
      const phone = normalizePhone(term);
      const digits = term.replace(/\D/g, '');
      userFilter.$or = [
        { email: { $regex: escapeRegex(term.toLowerCase()) } },
        ...(phone ? [{ phone }] : digits.length >= 4 ? [{ phone: { $regex: escapeRegex(digits) } }] : []),
      ];
    }
    if (query.suspended) userFilter.suspended = query.suspended === 'true' ? true : { $ne: true };
    if (query.planId || query.status) {
      const subFilter: Record<string, unknown> = {};
      if (query.planId) subFilter.planId = query.planId;
      if (query.status) subFilter.status = query.status;
      const subs = await this.col('subscriptions').find(subFilter, { projection: { userId: 1 } }).toArray();
      userFilter._id = { $in: subs.map((s) => s.userId) };
    }
    const [users, total] = await Promise.all([
      this.col('users')
        .find(userFilter, { projection: { email: 1, phone: 1, role: 1, suspended: 1, banReason: 1, bannedAt: 1, createdAt: 1 } })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .toArray(),
      this.col('users').countDocuments(userFilter),
    ]);
    const ids = users.map((u) => u._id);
    const [subs, accounts, links] = await Promise.all([
      this.col('subscriptions').find({ userId: { $in: ids } }).toArray(),
      this.col('brokerAccounts').aggregate<{ _id: Types.ObjectId; n: number }>([
        { $match: { ownerId: { $in: ids } } },
        { $group: { _id: '$ownerId', n: { $sum: 1 } } },
      ]).toArray(),
      this.col('telegram_user_links').find({ ownerId: { $in: ids } }, { projection: { ownerId: 1, status: 1, autoTradeEnabled: 1 } }).toArray(),
    ]);
    const subBy = new Map(subs.map((s) => [String(s.userId), s]));
    const accountsBy = new Map(accounts.map((a) => [String(a._id), a.n]));
    const linkBy = new Map(links.map((l) => [String(l.ownerId), l]));
    const now = new Date();
    return paged(
      users.map((u) => {
        const s = subBy.get(String(u._id));
        const link = linkBy.get(String(u._id));
        return {
          id: String(u._id),
          // Customers who signed up with a mobile number only are listed by that number.
          email: u.email || u.phone || '',
          phone: u.phone ?? null,
          role: u.role,
          suspended: Boolean(u.suspended),
          banReason: u.banReason ?? null,
          bannedAt: u.bannedAt ?? null,
          createdAt: u.createdAt,
          planId: s?.planId ?? null,
          status: s?.status ?? null,
          currentPeriodEnd: s?.currentPeriodEnd ?? null,
          activeAddons: ((s?.addons ?? []) as Array<{ planId: string; currentPeriodEnd: Date; pausedRemainingMs?: number }>)
            .filter((a) => new Date(a.currentPeriodEnd).getTime() > now.getTime() || (a.pausedRemainingMs ?? 0) > 0)
            .map((a) => ({
              planId: a.planId,
              currentPeriodEnd: a.currentPeriodEnd,
              paused: (a.pausedRemainingMs ?? 0) > 0,
            })),
          brokerAccounts: accountsBy.get(String(u._id)) ?? 0,
          telegram: link ? { status: link.status, autoTradeEnabled: Boolean(link.autoTradeEnabled) } : null,
        };
      }),
      total,
      page,
      limit,
    );
  }

  async customerDetail(customerId: string) {
    const oid = this.oid(customerId);
    const user = await this.col('users').findOne(
      { _id: oid },
      { projection: { email: 1, phone: 1, role: 1, suspended: 1, banReason: 1, bannedAt: 1, banShowMessage: 1, createdAt: 1 } },
    );
    if (!user) throw new NotFoundException('Customer not found.');
    const hasSubscription = (await this.col('subscriptions').countDocuments({ userId: oid })) > 0;
    const monthStartAt = monthStart(0);
    const [subscription, accounts, terminals, link, autoTrade, payments, audit, intentsNeedingCheck, usage] = await Promise.all([
      hasSubscription ? this.billing.usage(customerId) : Promise.resolve(null),
      this.col('brokerAccounts')
        .find({ ownerId: oid }, { projection: { platform: 1, displayName: 1, brokerName: 1, serverName: 1, accountLogin: 1, connectionStatus: 1, lastCheckedAt: 1, createdAt: 1 } })
        .toArray(),
      this.col('terminalSessions')
        .find({ customerId: oid }, { projection: { brokerAccountId: 1, connectionStatus: 1, desiredState: 1, lastConnectedAt: 1, lastError: 1, reconnectAttempts: 1 } })
        .toArray(),
      this.col('telegram_user_links').findOne(
        { ownerId: oid },
        { projection: { status: 1, phoneNumberMasked: 1, connectedAt: 1, autoTradeEnabled: 1, smartOrderEnabled: 1, lastError: 1 } },
      ),
      this.col('autoTradeSessions').countDocuments({ ownerId: oid, enabled: true }),
      this.col('payment_requests')
        .find({ userId: oid }, { projection: { screenshotDataUrl: 0 } })
        .sort({ createdAt: -1 })
        .limit(10)
        .toArray(),
      this.col('tradingAuditLogs').find({ actorId: oid }).sort({ createdAt: -1 }).limit(20).toArray(),
      this.col('telegramOrderIntents').countDocuments({ ownerId: oid, state: { $in: INTENTS_NEEDING_CHECK } }),
      this.companyBilling.usage(undefined, 'customer').catch(() => null),
    ]);
    const mine = usage?.rows.find((r) => 'customerId' in r && r.customerId === customerId) ?? null;
    return {
      customer: {
        id: customerId, email: user.email || user.phone || '', phone: user.phone ?? null, role: user.role,
        suspended: Boolean(user.suspended), banReason: user.banReason ?? null, bannedAt: user.bannedAt ?? null,
        banShowMessage: user.suspended ? user.banShowMessage !== false : null, createdAt: user.createdAt,
      },
      subscription,
      brokerAccounts: accounts.map((a) => ({ id: String(a._id), ...a, _id: undefined })),
      terminals: terminals.map((t) => ({ ...t, _id: undefined, brokerAccountId: String(t.brokerAccountId) })),
      telegram: link ? { ...link, _id: undefined } : null,
      autoTradeSessionsOn: autoTrade,
      orderIntentsNeedingCheck: intentsNeedingCheck,
      mrpcThisMonth: mine ? { since: monthStartAt, ...mine } : null,
      payments: payments.map((p) => ({ ...p, id: String(p._id), _id: undefined })),
      recentTradingActions: audit.map((a) => ({
        id: String(a._id),
        action: a.action,
        outcome: a.outcome,
        statusCode: a.statusCode,
        error: a.error,
        createdAt: a.createdAt,
      })),
    };
  }

  async updateSubscription(actorId: string, customerId: string, input: OwnerUpdateSubscriptionDto) {
    await this.requireCustomer(customerId);
    if (input.currentPeriodEnd && input.extendDays) {
      throw new BadRequestException('Give either currentPeriodEnd or extendDays, not both.');
    }
    const { note, ...patch } = input;
    const { before, after } = await this.billing.adminUpdateSubscription(customerId, patch);
    await this.audit(actorId, 'owner.subscription.update', customerId, {
      changes: patch,
      note,
      before: { planId: before.planId, status: before.status, currentPeriodEnd: before.currentPeriodEnd, limits: before.limits },
      after: { planId: after.planId, status: after.status, currentPeriodEnd: after.currentPeriodEnd, limits: after.limits },
    });
    // Free days or a plan given by the owner get a ₹0 "complimentary" invoice (limits-only edits do not).
    const beforeEnd = before.currentPeriodEnd ? new Date(before.currentPeriodEnd).getTime() : 0;
    const afterEnd = after.currentPeriodEnd ? new Date(after.currentPeriodEnd).getTime() : 0;
    const gaveTime = Boolean(input.extendDays && input.extendDays > 0) || afterEnd > beforeEnd;
    const changedPlan = Boolean(input.planId && input.planId !== before.planId);
    if (gaveTime || changedPlan) {
      await this.complimentaryInvoice(customerId, {
        kind: 'plan',
        planId: after.planId,
        periodStart: beforeEnd > Date.now() ? new Date(beforeEnd) : new Date(),
        periodEnd: afterEnd ? new Date(afterEnd) : undefined,
        note: note || (input.extendDays ? `Owner added ${input.extendDays} day(s)` : 'Given by the owner'),
      });
    }
    return after;
  }

  private async complimentaryInvoice(
    customerId: string,
    input: { kind: 'plan' | 'addon'; planId: string; periodStart?: Date; periodEnd?: Date; note?: string },
  ) {
    try {
      const user = await this.col('users').findOne({ _id: this.oid(customerId) }, { projection: { email: 1, phone: 1 } });
      await this.invoices.issueComplimentary({
        userId: customerId,
        customerEmail: String(user?.email || user?.phone || ''),
        ...input,
      });
    } catch (error) {
      this.logger.warn(`Complimentary invoice for ${customerId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async grantAddon(actorId: string, customerId: string, input: OwnerGrantAddonDto) {
    await this.requireCustomer(customerId);
    const subscription = await this.billing.grantAddon(customerId, input.planId, { source: 'admin', days: input.days });
    await this.audit(actorId, 'owner.addon.grant', customerId, { planId: input.planId, days: input.days, note: input.note });
    const end = (subscription as { addons?: Array<{ planId: string; currentPeriodEnd?: Date }> }).addons
      ?.find((a) => a.planId === input.planId)?.currentPeriodEnd;
    await this.complimentaryInvoice(customerId, {
      kind: 'addon',
      planId: input.planId,
      periodStart: new Date(),
      periodEnd: end ?? undefined,
      note: input.note || `Owner gave ${input.days} day(s)`,
    });
    return subscription;
  }

  async revokeAddon(actorId: string, customerId: string, planId: string) {
    await this.requireCustomer(customerId);
    const subscription = await this.billing.revokeAddon(customerId, planId);
    await this.audit(actorId, 'owner.addon.revoke', customerId, { planId });
    return subscription;
  }

  // ── Plans ─────────────────────────────────────────────────────────────

  async listPlans() {
    const [plans, counts] = await Promise.all([
      this.plans.listAll(),
      this.col('subscriptions').aggregate<{ _id: string; n: number }>([{ $group: { _id: '$planId', n: { $sum: 1 } } }]).toArray(),
    ]);
    const now = new Date();
    const addonCounts = await this.col('subscriptions')
      .aggregate<{ _id: string; n: number }>([
        { $unwind: '$addons' },
        { $match: { 'addons.currentPeriodEnd': { $gt: now } } },
        { $group: { _id: '$addons.planId', n: { $sum: 1 } } },
      ])
      .toArray();
    const customersBy = new Map([...counts, ...addonCounts].map((c) => [c._id, c.n]));
    return {
      features: PLAN_FEATURES,
      featureAccessEnforced: this.billing.featureAccessEnforced(),
      plans: plans.map((p) => ({ ...p, customers: customersBy.get(p.id) ?? 0 })),
    };
  }

  async createPlan(actorId: string, input: OwnerCreatePlanDto) {
    const plan = await this.plans.createPlan(input);
    await this.audit(actorId, 'owner.plan.create', undefined, { planId: plan.id, kind: plan.kind, input });
    return plan;
  }

  async updatePlan(actorId: string, planId: string, input: OwnerPlanFieldsDto) {
    const before = (await this.plans.featureMap([planId])).get(planId);
    if (!before) throw new NotFoundException(`Unknown billing plan: ${planId}`);
    const plan = await this.plans.updatePlan(planId, input);
    await this.audit(actorId, 'owner.plan.update', undefined, { planId, changes: input, before });
    return plan;
  }

  // ── Operations ────────────────────────────────────────────────────────

  async orderIntents(state: string | undefined, page: number, limit: number, skip: number) {
    const filter: Record<string, unknown> = {};
    if (state === 'needs_check') filter.state = { $in: INTENTS_NEEDING_CHECK };
    else if (state) filter.state = state;
    const [rows, total] = await Promise.all([
      this.col('telegramOrderIntents').find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
      this.col('telegramOrderIntents').countDocuments(filter),
    ]);
    const emails = await this.emailsById(rows.map((r) => r.ownerId));
    return paged(
      rows.map((r) => ({
        id: String(r._id),
        customerId: String(r.ownerId),
        customerEmail: emails.get(String(r.ownerId)) ?? null,
        accountId: String(r.accountId),
        groupId: r.groupId,
        messageId: r.messageId,
        symbol: r.symbol,
        side: r.side,
        volume: r.volume,
        state: r.state,
        ticket: r.ticket ?? null,
        error: r.error ?? null,
        reconcileAttempts: r.reconcileAttempts ?? 0,
        createdAt: r.createdAt,
        resolvedAt: r.resolvedAt ?? null,
      })),
      total,
      page,
      limit,
    );
  }

  // ── helpers ───────────────────────────────────────────────────────────

  private oid(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid customer id.');
    return new Types.ObjectId(id);
  }

  private async requireCustomer(customerId: string) {
    const exists = await this.col('users').countDocuments({ _id: this.oid(customerId) });
    if (!exists) throw new NotFoundException('Customer not found.');
  }

  private async audit(actorId: string, action: string, targetUserId: string | undefined, details: Record<string, unknown>) {
    await this.auditLogs.create({
      actorUserId: new Types.ObjectId(actorId),
      action,
      ...(targetUserId ? { targetUserId: new Types.ObjectId(targetUserId) } : {}),
      details,
    });
  }
}
