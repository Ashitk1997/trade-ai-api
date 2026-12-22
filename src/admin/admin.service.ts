import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AutoTradeSession } from '../auto-trade/auto-trade.schema';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { StrategyAssignment } from '../strategies/strategy-assignment.schema';
import { User } from '../users/user.schema';
import type { UserRole } from '../users/user-role';
import { Subscription, SubscriptionPlanId } from '../billing/subscription.schema';
import { BillingService } from '../billing/billing.service';
import { AdminAudit } from './admin-audit.schema';
import { forgetAccountBlock } from '../auth/account-block';
import { AccountBanService } from './account-ban.service';

@Injectable()
export class AdminService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    @InjectModel(AutoTradeSession.name) private readonly autoSessions: Model<AutoTradeSession>,
    @InjectModel(StrategyAssignment.name) private readonly assignments: Model<StrategyAssignment>,
    @InjectModel(Subscription.name) private readonly subscriptions: Model<Subscription>,
    @InjectModel(AdminAudit.name) private readonly auditLogs: Model<AdminAudit>,
    private readonly billing: BillingService,
    private readonly bans: AccountBanService,
  ) {}

  async overview() {
    const [users, brokers, activeAuto, assignments, paidSubs, superAdmins] = await Promise.all([
      this.users.countDocuments().exec(),
      this.accounts.countDocuments().exec(),
      this.autoSessions.countDocuments({ enabled: true }).exec(),
      this.assignments.countDocuments({ enabled: true }).exec(),
      this.subscriptions.countDocuments({ planId: { $ne: 'starter' }, status: 'active' }).exec(),
      this.users.countDocuments({ role: 'super_admin' }).exec(),
    ]);

    return {
      platform: 'Trade Nexus AI',
      totals: {
        users,
        brokerAccounts: brokers,
        activeAutoTradeSessions: activeAuto,
        activeStrategyAssignments: assignments,
        paidSubscriptions: paidSubs,
        superAdmins,
      },
      health: {
        api: 'ok',
        billing: 'catalog',
        execution: 'metarpc',
      },
    };
  }

  async listUsers(skip = 0, limit = 40, q?: string) {
    const filter: Record<string, unknown> = {};
    if (q?.trim()) {
      const term = q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [{ email: { $regex: term, $options: 'i' } }, { phone: { $regex: term.replace(/\D/g, '') || term } }];
    }
    const capped = Math.min(Math.max(limit, 1), 100);
    const [rows, total] = await Promise.all([
      this.users
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(capped)
        .select('_id email phone role suspended createdAt')
        .lean()
        .exec(),
      this.users.countDocuments(filter).exec(),
    ]);
    const userIds = rows.map((row) => row._id as Types.ObjectId);
    const [subs, brokerAgg] = await Promise.all([
      this.subscriptions.find({ userId: { $in: userIds } }).lean().exec(),
      this.accounts.aggregate<{ _id: Types.ObjectId; count: number }>([
        { $match: { ownerId: { $in: userIds } } },
        { $group: { _id: '$ownerId', count: { $sum: 1 } } },
      ]),
    ]);
    const subByUser = new Map(subs.map((s) => [String(s.userId), s]));
    const brokersByUser = new Map(brokerAgg.map((b) => [String(b._id), b.count]));

    return {
      total,
      skip,
      limit: capped,
      users: rows.map((row) => {
        const id = String(row._id);
        const sub = subByUser.get(id);
        return {
          id,
          email: row.email || row.phone || '',
          phone: row.phone ?? null,
          role: row.role,
          suspended: Boolean(row.suspended),
          createdAt: (row as { createdAt?: Date }).createdAt,
          planId: sub?.planId ?? 'starter',
          subscriptionStatus: sub?.status ?? 'trialing',
          brokerAccounts: brokersByUser.get(id) ?? 0,
        };
      }),
    };
  }

  async setUserRole(actorUserId: string, targetUserId: string, role: UserRole) {
    this.assertNotSelf(actorUserId, targetUserId, 'change your own role');
    const user = await this.requireUser(targetUserId);
    user.role = role;
    await user.save();
    await this.recordAudit(actorUserId, 'user.role', targetUserId, { role });
    return { id: targetUserId, email: user.email, role: user.role, suspended: user.suspended };
  }

  /**
   * Ban: no login, signed out of every app within 30 s (AuthGuard), and everything running stopped. `showMessage`
   * (default true) tells the user the account is blocked. Unban only lets the user in again.
   */
  async setUserSuspended(
    actorUserId: string, targetUserId: string, suspended: boolean, options: { reason?: string; showMessage?: boolean } = {},
  ) {
    this.assertNotSelf(actorUserId, targetUserId, 'ban your own account');
    const user = await this.requireUser(targetUserId);
    if (suspended && user.role === 'super_admin') throw new BadRequestException('The owner account cannot be banned.');
    user.suspended = suspended;
    if (suspended) {
      user.banReason = options.reason?.trim() || undefined;
      user.bannedAt = new Date();
      user.bannedBy = actorUserId;
      user.banShowMessage = options.showMessage !== false;
    } else {
      user.banReason = undefined;
      user.bannedAt = undefined;
      user.bannedBy = undefined;
      user.banShowMessage = undefined;
    }
    await user.save();
    forgetAccountBlock(targetUserId);
    const stopped = suspended ? await this.bans.stopEverything(targetUserId) : undefined;
    await this.recordAudit(actorUserId, suspended ? 'user.ban' : 'user.unban', targetUserId, {
      suspended, ...(suspended ? { reason: user.banReason, showMessage: user.banShowMessage, stopped } : {}),
    });
    return {
      id: targetUserId, email: user.email, role: user.role, suspended: user.suspended,
      banReason: user.banReason ?? null, bannedAt: user.bannedAt ?? null, banShowMessage: user.banShowMessage ?? null,
    };
  }

  async setUserPlan(actorUserId: string, targetUserId: string, planId: string) {
    await this.requireUser(targetUserId);
    const subscription = await this.billing.selectPlan(targetUserId, planId);
    await this.recordAudit(actorUserId, 'user.plan', targetUserId, { planId });
    return { userId: targetUserId, subscription };
  }

  async listAudit(limit = 50) {
    const capped = Math.min(Math.max(limit, 1), 100);
    const rows = await this.auditLogs.find().sort({ createdAt: -1 }).limit(capped).lean().exec();
    const actorIds = [...new Set(rows.map((r) => String(r.actorUserId)))];
    const actors = await this.users.find({ _id: { $in: actorIds } }).select('email').lean().exec();
    const emailById = new Map(actors.map((a) => [String(a._id), a.email]));

    return rows.map((row) => ({
      id: String(row._id),
      action: row.action,
      actorUserId: String(row.actorUserId),
      actorEmail: emailById.get(String(row.actorUserId)) ?? '—',
      targetUserId: row.targetUserId ? String(row.targetUserId) : undefined,
      details: row.details ?? {},
      createdAt: (row as { createdAt?: Date }).createdAt,
    }));
  }

  private assertNotSelf(actorUserId: string, targetUserId: string, action: string) {
    if (actorUserId === targetUserId) {
      throw new BadRequestException(`Super admin cannot ${action}.`);
    }
  }

  private async requireUser(userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user id.');
    }
    const user = await this.users.findById(userId).exec();
    if (!user) throw new NotFoundException('User not found.');
    return user;
  }

  private async recordAudit(
    actorUserId: string,
    action: string,
    targetUserId: string,
    details?: Record<string, unknown>,
  ) {
    await this.auditLogs.create({
      actorUserId: new Types.ObjectId(actorUserId),
      action,
      targetUserId: new Types.ObjectId(targetUserId),
      details,
    });
  }
}