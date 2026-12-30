import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { User } from '../users/user.schema';
import { StrategyAccessSettings } from './strategy-access.schema';
import { STRATEGY_OFF, strategyKey, strategyOn, TELEGRAM_OFF, type StrategyMarket, type StrategyOverride } from './strategy-access.util';

const CACHE_MS = 15_000;

/** What the owner opened for one account. */
export type AccountAccess = {
  /** The platform owner: everything, always. */
  owner: boolean;
  /** May choose Telegram groups; without it nothing of this account is sent to Telegram either. */
  telegram: boolean;
  allows: (market: StrategyMarket, strategyId: string) => boolean;
};

const EVERYTHING: AccountAccess = { owner: true, telegram: true, allows: () => true };

/**
 * The owner decides which strategies customers have (one list for all, with exceptions per customer) and which customers
 * have the Telegram group settings (off until the owner opens them). Checked where a new alert, trade or backtest
 * starts; an open trade is always managed to its end.
 */
@Injectable()
export class StrategyAccessService {
  private readonly logger = new Logger(StrategyAccessService.name);
  private global: { at: number; disabled: string[] } | null = null;
  private readonly accounts = new Map<string, { at: number; access: AccountAccess }>();

  constructor(
    @InjectModel(StrategyAccessSettings.name) private readonly settings: Model<StrategyAccessSettings>,
    @InjectModel(User.name) private readonly users: Model<User>,
  ) {}

  /** Keys of the strategies switched off for everybody. */
  async disabled(): Promise<string[]> {
    if (this.global && Date.now() - this.global.at < CACHE_MS) return this.global.disabled;
    const row = await this.settings.findOne({ key: 'global' }).lean().exec();
    this.global = { at: Date.now(), disabled: row?.disabled ?? [] };
    return this.global.disabled;
  }

  /** Up to 15 seconds old. When the database cannot be read the last answer counts. */
  async of(userId: string): Promise<AccountAccess> {
    // Rows of the server itself (the yearly backtests) have no user.
    if (!isValidObjectId(userId)) return EVERYTHING;
    const known = this.accounts.get(userId);
    if (known && Date.now() - known.at < CACHE_MS) return known.access;
    try {
      const [disabled, user] = await Promise.all([
        this.disabled(), this.users.findById(userId).select('role strategyOverrides telegramSettings').lean().exec(),
      ]);
      const overrides = user?.strategyOverrides ?? [];
      const access: AccountAccess = user?.role === 'super_admin' ? EVERYTHING : {
        owner: false,
        telegram: user?.telegramSettings === true,
        allows: (market, id) => strategyOn(strategyKey(market, id), disabled, overrides),
      };
      this.accounts.set(userId, { at: Date.now(), access });
      return access;
    } catch (error) {
      if (!known) throw error;
      this.logger.warn(`Access of ${userId} could not be read: ${error instanceof Error ? error.message : String(error)}`);
      return known.access;
    }
  }

  async allows(userId: string, market: StrategyMarket, strategyId: string): Promise<boolean> {
    return (await this.of(userId)).allows(market, strategyId);
  }

  async telegram(userId: string): Promise<boolean> {
    return (await this.of(userId)).telegram;
  }

  async assertStrategy(userId: string, market: StrategyMarket, strategyId: string): Promise<void> {
    if (await this.allows(userId, market, strategyId)) return;
    throw new ForbiddenException({ statusCode: 403, code: 'STRATEGY_OFF', message: STRATEGY_OFF });
  }

  async assertTelegram(userId: string): Promise<void> {
    if (await this.telegram(userId)) return;
    throw new ForbiddenException({ statusCode: 403, code: 'TELEGRAM_OFF', message: TELEGRAM_OFF });
  }

  /** Setting another Telegram group needs the owner's permission; keeping or clearing the present one does not. */
  async assertChat(userId: string, next?: string | null, before?: string | null): Promise<void> {
    if (next?.trim() && next.trim() !== before?.trim()) await this.assertTelegram(userId);
  }

  // ── The owner's side ──

  async setDisabled(actorId: string, disabled: string[]): Promise<void> {
    await this.settings.updateOne({ key: 'global' }, { $set: { disabled, updatedBy: actorId } }, { upsert: true }).exec();
    this.forget();
    this.logger.log(`Strategies switched off for customers by ${actorId}: ${disabled.join(', ') || 'none'}`);
  }

  /** Null when there is no such user. */
  async customer(userId: string): Promise<{ owner: boolean; telegramSettings: boolean; overrides: StrategyOverride[] } | null> {
    const user = isValidObjectId(userId)
      ? await this.users.findById(userId).select('role strategyOverrides telegramSettings').lean().exec() : null;
    return user && {
      owner: user.role === 'super_admin', telegramSettings: user.telegramSettings === true,
      overrides: (user.strategyOverrides ?? []).map(({ key, enabled }) => ({ key, enabled })),
    };
  }

  async setCustomer(actorId: string, userId: string, change: { telegramSettings?: boolean; overrides?: StrategyOverride[] }): Promise<void> {
    await this.users.updateOne({ _id: userId }, {
      $set: {
        ...(change.telegramSettings === undefined ? {} : { telegramSettings: change.telegramSettings }),
        ...(change.overrides === undefined ? {} : { strategyOverrides: change.overrides }),
      },
    }).exec();
    this.forget();
    this.logger.log(`Access of ${userId} changed by ${actorId}: ${JSON.stringify(change)}`);
  }

  private forget() {
    this.global = null;
    this.accounts.clear();
  }
}
