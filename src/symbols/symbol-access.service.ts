import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User } from '../users/user.schema';
import { SymbolSettings } from './symbol-settings.schema';
import {
  DEFAULT_SYMBOL_LIST,
  SymbolListEntry,
  cleanOwnerList,
  matchListedSymbol,
  symbolBlockReason,
  symbolKey,
  userSymbolView,
} from './symbol-access.util';

const CACHE_MS = 15_000;

@Injectable()
export class SymbolAccessService {
  private readonly logger = new Logger(SymbolAccessService.name);
  private cache: { list: SymbolListEntry[]; at: number } | null = null;

  constructor(
    @InjectModel(SymbolSettings.name) private readonly settings: Model<SymbolSettings>,
    @InjectModel(User.name) private readonly users: Model<User>,
  ) {}

  /** Owner master list. Created with the default list on first read. */
  async ownerList(): Promise<SymbolListEntry[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.list;
    const doc = await this.settings
      .findOneAndUpdate(
        { key: 'global' },
        { $setOnInsert: { symbols: DEFAULT_SYMBOL_LIST.map((row) => ({ ...row })) } },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .exec();
    const list = (doc?.symbols ?? []).map((row) => ({ symbol: row.symbol, enabled: row.enabled === true }));
    this.cache = { list, at: Date.now() };
    return list;
  }

  async updateOwnerList(actorId: string, input: SymbolListEntry[]) {
    const cleaned = cleanOwnerList(input);
    if (typeof cleaned === 'string') throw new BadRequestException(cleaned);
    await this.settings
      .updateOne({ key: 'global' }, { $set: { symbols: cleaned, updatedBy: actorId } }, { upsert: true })
      .exec();
    this.cache = null;
    this.logger.log(`Owner symbol list updated by ${actorId}: ${cleaned.filter((row) => row.enabled).length}/${cleaned.length} enabled`);
    return { symbols: cleaned };
  }

  private async userDisabled(userId: string): Promise<string[]> {
    if (!Types.ObjectId.isValid(userId)) return [];
    const user = await this.users.findById(userId).select('disabledSymbols').lean().exec();
    return user?.disabledSymbols ?? [];
  }

  /** The list as one user sees it, plus the symbols that are on for them. */
  async forUser(userId: string) {
    const [list, disabled] = await Promise.all([this.ownerList(), this.userDisabled(userId)]);
    const symbols = userSymbolView(list, disabled);
    return { symbols, enabled: symbols.filter((row) => row.enabled).map((row) => row.symbol) };
  }

  /** Customer switch: only symbols the owner enabled can be switched. */
  async setUserSymbol(userId: string, symbol: string, enabled: boolean) {
    const list = await this.ownerList();
    const entry = list.find((row) => symbolKey(row.symbol) === symbolKey(symbol));
    if (!entry) throw new NotFoundException(`${symbol} is not in the symbol list.`);
    if (!entry.enabled && enabled) {
      throw new ConflictException(`${entry.symbol} is disabled by the platform owner.`);
    }
    const disabled = new Set((await this.userDisabled(userId)).map(symbolKey));
    if (enabled) disabled.delete(symbolKey(entry.symbol));
    else disabled.add(symbolKey(entry.symbol));
    const stored = list.filter((row) => disabled.has(symbolKey(row.symbol))).map((row) => row.symbol);
    await this.users.updateOne({ _id: new Types.ObjectId(userId) }, { $set: { disabledSymbols: stored } }).exec();
    return this.forUser(userId);
  }

  /** Why a new trade on this symbol is refused for this user, or null when it is allowed. */
  async blockReason(userId: string, symbol: string): Promise<string | null> {
    const list = await this.ownerList();
    if (!matchListedSymbol(symbol, list)) return null;
    return symbolBlockReason(symbol, list, await this.userDisabled(userId));
  }

  /**
   * Test for "may this user see alerts and news of this symbol": false only for symbols switched off by the
   * owner or the user. Unlisted symbols pass, as for trades. Never use it to hide updates of open trades.
   */
  async visibleTo(userId: string): Promise<(symbol: string) => boolean> {
    const [list, disabled] = await Promise.all([this.ownerList(), this.userDisabled(userId)]);
    return (symbol) => symbolBlockReason(symbol, list, disabled) === null;
  }

  /** Throws 409 when a new trade on this symbol is not allowed for this user. */
  async assertTradeAllowed(userId: string, symbol: string): Promise<void> {
    const reason = await this.blockReason(userId, symbol);
    if (reason) throw new ConflictException(reason);
  }
}
