import { normalizeReentrySlRows } from '../auto-trade/reentry-sl-by-symbol.util';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { AuthenticatedRequest } from '../auth/auth.guard';
import {
  AccountTradingState,
  applyAccountTradingPatch,
  DEFAULT_ACCOUNT_TRADING_STATE,
} from './broker-account-controls';
import { BrokerAccount, BrokerAccountDocument, BrokerPlatform } from './broker-account.schema';
import { CreateBrokerAccountDto } from './dto/create-broker-account.dto';
import { UpdateBrokerAccountDto } from './dto/update-broker-account.dto';
import {
  normalizeAccountDailyMinProfitApproachUsd,
  normalizeAccountDailyMinProfitUsd,
} from './account-daily-min-profit.util';
import { PlaceOrderDto } from './dto/place-order.dto';
import { PlaceBulkOrdersDto } from './dto/place-bulk-orders.dto';
import { CancelPendingBulkDto } from './dto/cancel-pending-bulk.dto';
import { ManualProfitProtectBulkDto } from './dto/manual-profit-protect-bulk.dto';
import { normalizeProfitProtectSettings } from '../telegram-group-signals/telegram-profit-protect.util';
import type { TelegramAccountProfitProtectSettings } from '../telegram-group-signals/telegram-profit-protect.types';
import { ClosePositionsBulkDto } from './dto/close-positions-bulk.dto';
import { ModifyPositionsBulkDto } from './dto/modify-positions-bulk.dto';
import { ModifyOrderDto } from './dto/modify-order.dto';
import { normalizeCloseVolume } from './close-volume.util';
import {
  executionSideLabel,
  isMarketExecutionType,
  MT5_METARPC_OPERATION,
  Mt5ExecutionType,
  needsEntryPrice,
  needsStopLimitPrice,
} from './mt5-order-types';
import { MANUAL_TRADE_ORDER_COMMENT } from '../auto-trade/auto-trade-order.constants';
import { CredentialEncryptionService } from './credential-encryption.service';
import { MetaRpcAdapter } from './metarpc-adapter';
import { MetaRpcConnectionService } from './metarpc-connection.service';
import { MetaRpcTerminalNotFoundError, MetaRpcUnknownOutcomeError } from './metarpc.types';
import { TerminalStreamRegistry } from './terminal-stream-registry';
import { AutoTradeSession } from '../auto-trade/auto-trade.schema';
import { TradeJournal } from '../auto-trade/trade-journal.schema';
import { istDayEndExclusiveUtc, istDayStartUtc } from '../auto-trade/trade-journal.service';
import { StrategyAssignment } from '../strategies/strategy-assignment.schema';
import { BillingService } from '../billing/billing.service';
import { NewsBlockedException, NewsRiskFilterService } from '../news';
import { SymbolAccessService } from '../symbols/symbol-access.service';
import { getPositionMonitor } from './position-monitor.port';
import { getTerminalLifecycle } from './terminal-lifecycle.port';
import { BrokerSymbolConfig, normalizeBrokerSymbolConfig, resolveBrokerSymbol } from './broker-symbol.util';
import { findOrdersByComment, OrderRecoveryCriteria } from './order-recovery.util';
import { normalizeProfitLockGivebackPct, profitLockBlocksNewOrder } from './account-daily-min-profit.util';
import type { LossGuardSymbolValue } from '../auto-trade/loss-guard.util';

@Injectable()
export class BrokerAccountService {
  private readonly logger = new Logger(BrokerAccountService.name);
  private readonly symbolConfigCache = new Map<string, { at: number; config: BrokerSymbolConfig }>();

  constructor(
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    @InjectModel(AutoTradeSession.name) private readonly autoTradeSessions: Model<AutoTradeSession>,
    @InjectModel(StrategyAssignment.name) private readonly strategyAssignments: Model<StrategyAssignment>,
    @InjectModel(TradeJournal.name) private readonly tradeJournals: Model<TradeJournal>,
    private readonly encryption: CredentialEncryptionService,
    private readonly connections: MetaRpcConnectionService,
    private readonly streams: TerminalStreamRegistry,
    private readonly billing: BillingService,
    private readonly newsRisk: NewsRiskFilterService,
    private readonly symbolAccess?: SymbolAccessService,
  ) {}

  async create(ownerId: string, input: CreateBrokerAccountDto) {
    const existing = await this.accounts.countDocuments({ ownerId: new Types.ObjectId(ownerId) }).exec();
    await this.billing.assertCanAddBrokerAccount(ownerId, existing);
    if (input.connectionMode === 'HOST' && input.port === undefined) {
      throw new ConflictException('A port is required for host-based connections.');
    }
    const controls = applyAccountTradingPatch(DEFAULT_ACCOUNT_TRADING_STATE, {
      enabled: input.enabled,
      tradingMode: input.tradingMode,
      liveTradingEnabled: input.liveTradingEnabled,
      tradingAllowed: input.tradingAllowed,
    });
    try {
      const account = await this.accounts.create({
        ownerId: new Types.ObjectId(ownerId),
        platform: input.platform,
        displayName: input.displayName.trim(),
        brokerName: input.brokerName.trim(),
        serverName: input.serverName.trim(),
        accountLogin: input.accountLogin.trim(),
        password: this.encryption.encrypt(input.password),
        connectionMode: input.connectionMode,
        port: input.port,
        connectionStatus: 'DISCONNECTED',
        enabled: controls.enabled,
        tradingMode: controls.tradingMode,
        liveTradingEnabled: controls.liveTradingEnabled,
        tradingAllowed: controls.tradingAllowed,
      });
      this.logger.log(this.controlLog(account.id, controls));
      return this.toPublicAccount(account);
    } catch (error) {
      if (this.isDuplicateKey(error)) {
        throw new ConflictException('This broker account is already registered.');
      }
      throw error;
    }
  }

  async update(ownerId: string, accountId: string, input: UpdateBrokerAccountDto) {
    const hasCredentials = input.serverName !== undefined
      || input.accountLogin !== undefined
      || input.password !== undefined
      || input.connectionMode !== undefined
      || input.port !== undefined;
    const hasControls = input.enabled !== undefined
      || input.tradingMode !== undefined
      || input.liveTradingEnabled !== undefined
      || input.tradingAllowed !== undefined;
    const hasDisplayName = input.displayName !== undefined;
    const hasDailyMinProfit =
      input.dailyMinProfitUsd !== undefined
      || input.dailyMinProfitApproachUsd !== undefined
      || input.dailyProfitLockGivebackPct !== undefined
      || input.dailyProfitLockKeepTrading !== undefined;
    const hasSymbols = input.symbolMap !== undefined || input.symbolSuffix !== undefined;
    if (!hasCredentials && !hasControls && !hasDisplayName && !hasDailyMinProfit && !hasSymbols) {
      throw new BadRequestException('Provide account details or trading controls to update.');
    }
    const account = await this.findOwnedWithPassword(ownerId, accountId);
    const nextControls = hasControls
      ? applyAccountTradingPatch(this.tradingState(account), {
          enabled: input.enabled,
          tradingMode: input.tradingMode,
          liveTradingEnabled: input.liveTradingEnabled,
          tradingAllowed: input.tradingAllowed,
        })
      : undefined;
    if (input.connectionMode === 'HOST' && input.port === undefined && account.connectionMode !== 'HOST') {
      throw new BadRequestException('A port is required when switching to host-based connections.');
    }

    if (input.displayName !== undefined) {
      account.displayName = input.displayName.trim();
    }

    if (hasCredentials) {
      if (input.serverName !== undefined) account.serverName = input.serverName.trim();
      if (input.accountLogin !== undefined) account.accountLogin = input.accountLogin.trim();
      if (input.password !== undefined) account.password = this.encryption.encrypt(input.password);
      if (input.connectionMode !== undefined) account.connectionMode = input.connectionMode;
      if (input.port !== undefined) account.port = input.port;

      if (account.terminalId) {
        try {
          await this.dropTerminal(account.platform, account.terminalId);
        } catch (error) {
          if (!(error instanceof MetaRpcTerminalNotFoundError)) throw error;
        }
      }
      this.forgetTerminal(account);
      account.connectionStatus = 'DISCONNECTED';
      account.keepSession = false;
      account.lastConnectionError = undefined;
      account.lastCheckedAt = new Date();
      // Login details changed: the customer reconnects explicitly; do not auto re-login with new credentials.
      getTerminalLifecycle()?.onUserDisconnected({ accountId: account.id });
    }

    if (nextControls) {
      account.enabled = nextControls.enabled;
      account.tradingMode = nextControls.tradingMode;
      account.liveTradingEnabled = nextControls.liveTradingEnabled;
      account.tradingAllowed = nextControls.tradingAllowed;
      this.logger.log(this.controlLog(account.id, nextControls));
    }
    if (input.dailyMinProfitUsd !== undefined) {
      account.dailyMinProfitUsd = normalizeAccountDailyMinProfitUsd(input.dailyMinProfitUsd);
      if (account.dailyMinProfitUsd <= 0) {
        account.dailyMinProfitGate = undefined;
      }
    }
    if (input.dailyProfitLockGivebackPct !== undefined) {
      account.dailyProfitLockGivebackPct = normalizeProfitLockGivebackPct(input.dailyProfitLockGivebackPct);
    }
    if (input.dailyProfitLockKeepTrading !== undefined) {
      account.dailyProfitLockKeepTrading = input.dailyProfitLockKeepTrading === true;
    }
    if (input.dailyMinProfitApproachUsd !== undefined) {
      const min = normalizeAccountDailyMinProfitUsd(
        input.dailyMinProfitUsd ?? account.dailyMinProfitUsd,
      );
      account.dailyMinProfitApproachUsd = normalizeAccountDailyMinProfitApproachUsd(
        input.dailyMinProfitApproachUsd,
        min,
      );
    }
    if (hasSymbols) {
      let normalized: ReturnType<typeof normalizeBrokerSymbolConfig>;
      try {
        normalized = normalizeBrokerSymbolConfig({
          symbolMap: input.symbolMap ?? account.symbolMap,
          symbolSuffix: input.symbolSuffix ?? account.symbolSuffix,
        });
      } catch (error) {
        throw new BadRequestException(error instanceof Error ? error.message : 'Invalid symbol mapping.');
      }
      account.symbolMap = normalized.symbolMap;
      account.symbolSuffix = normalized.symbolSuffix;
      account.markModified('symbolMap');
      this.symbolConfigCache.delete(account.id);
    }
    await account.save();
    return this.toPublicAccount(account);
  }

  async list(ownerId: string, options?: { refresh?: boolean }) {
    const accounts = await this.accounts
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .sort({ createdAt: -1 })
      .exec();
    const refreshed = options?.refresh === false
      ? accounts
      : await this.mapWithConcurrency(accounts, 6, (account) => this.refreshAccountSnapshot(account));
    return refreshed.map((account) => this.toPublicAccount(account));
  }

  async listOpenPositions(
    ownerId: string,
    accountId?: string,
    /** fresh: read the broker now instead of the few-seconds-old cached list. */
    meta?: { ownerEmail?: string; includeAccountSummary?: boolean; fresh?: boolean },
  ) {
    const includeAccountSummary = meta?.includeAccountSummary !== false;
    const query: Record<string, unknown> = { ownerId: new Types.ObjectId(ownerId) };
    if (accountId) {
      if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
      query._id = accountId;
    }

    const accounts = await this.accounts.find(query).sort({ createdAt: -1 }).exec();
    const positions: Array<{
      accountId: string;
      displayName?: string;
      brokerName: string;
      accountLogin: string;
      platform: BrokerPlatform;
      connectionStatus: string;
      ticket: number;
      symbol: string;
      side: 'BUY' | 'SELL';
      volume: number;
      priceOpen: number;
      stopLoss?: number;
      takeProfit?: number;
      profit?: number;
      comment?: string;
    }> = [];

    let totalBalance = 0;
    let totalEquity = 0;
    let connectedAccounts = 0;
    let currency = '';

    for (const account of accounts) {
      if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
        continue;
      }
      connectedAccounts += 1;
      if (meta?.fresh) this.connections.invalidateTerminalPositionReads(account.platform, account.terminalId);
      if (includeAccountSummary) {
        try {
          const summary = await this.connections.accountSummary(account.platform, account.terminalId);
          if (summary.balance !== undefined) totalBalance += summary.balance;
          if (summary.equity !== undefined) totalEquity += summary.equity;
          if (!currency && summary.currency) currency = summary.currency;
        } catch (error) {
          this.logger.warn(
            `Could not load account summary for ${account.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      try {
        const rows = await this.connections.listPositions(account.platform, account.terminalId);
        for (const row of rows) {
          positions.push({
            accountId: String(account.id),
            displayName: account.displayName,
            brokerName: account.brokerName,
            accountLogin: account.accountLogin,
            platform: account.platform,
            connectionStatus: account.connectionStatus,
            ticket: row.ticket,
            symbol: row.symbol,
            side: row.side,
            volume: row.volume,
            priceOpen: row.priceOpen,
            stopLoss: row.stopLoss,
            takeProfit: row.takeProfit,
            profit: row.profit,
            comment: row.comment,
          });
        }
      } catch (error) {
        this.logger.warn(
          `Could not load positions for account ${account.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const totalFloatingProfit = positions.reduce((sum, row) => sum + (row.profit ?? 0), 0);
    return {
      positions,
      summary: {
        totalPositions: positions.length,
        totalFloatingProfit,
        totalBalance,
        totalEquity,
        connectedAccounts,
        currency: currency || undefined,
        ownerId,
        ownerEmail: meta?.ownerEmail,
      },
    };
  }

  async listPendingOrders(
    ownerId: string,
    accountId?: string,
    meta?: { ownerEmail?: string },
  ) {
    const query: Record<string, unknown> = { ownerId: new Types.ObjectId(ownerId) };
    if (accountId) {
      if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
      query._id = accountId;
    }

    const accounts = await this.accounts.find(query).sort({ createdAt: -1 }).exec();
    const orders: Array<{
      accountId: string;
      displayName?: string;
      brokerName: string;
      accountLogin: string;
      platform: BrokerPlatform;
      connectionStatus: string;
      ticket: number;
      symbol: string;
      side: 'BUY' | 'SELL';
      volume: number;
      priceOpen: number;
      stopLoss?: number;
      takeProfit?: number;
      orderType?: string;
    }> = [];

    let connectedAccounts = 0;

    for (const account of accounts) {
      if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
        continue;
      }
      connectedAccounts += 1;
      try {
        const rows = await this.connections.listPendingOrders(account.platform, account.terminalId);
        for (const row of rows) {
          orders.push({
            accountId: String(account.id),
            displayName: account.displayName,
            brokerName: account.brokerName,
            accountLogin: account.accountLogin,
            platform: account.platform,
            connectionStatus: account.connectionStatus,
            ticket: row.ticket,
            symbol: row.symbol,
            side: row.side,
            volume: row.volume,
            priceOpen: row.priceOpen,
            stopLoss: row.stopLoss,
            takeProfit: row.takeProfit,
            orderType: row.orderType,
          });
        }
      } catch (error) {
        this.logger.warn(
          `Could not load pending orders for account ${account.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return {
      orders,
      summary: {
        totalOrders: orders.length,
        connectedAccounts,
        ownerId,
        ownerEmail: meta?.ownerEmail,
      },
    };
  }

  async listTradeHistory(
    ownerId: string,
    accountId?: string,
    meta?: { ownerEmail?: string; pageSize?: number; fromIst?: string; toIst?: string },
  ) {
    const query: Record<string, unknown> = { ownerId: new Types.ObjectId(ownerId) };
    if (accountId) {
      if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
      query._id = accountId;
    }

    const accounts = await this.accounts.find(query).sort({ createdAt: -1 }).exec();
    if (accountId && accounts.length === 0) throw new NotFoundException('Broker account not found.');
    const accountMeta = new Map(
      accounts.map((row) => [
        String(row.id),
        {
          displayName: row.displayName,
          brokerName: row.brokerName,
          accountLogin: row.accountLogin,
        },
      ]),
    );
    const closedSince = meta?.fromIst ? istDayStartUtc(meta.fromIst) : undefined;
    const closedBefore = meta?.toIst ? istDayEndExclusiveUtc(meta.toIst) : undefined;
    const pageSize = meta?.pageSize ?? (closedSince || closedBefore ? 200 : 80);
    const trades: Array<{
      accountId: string;
      displayName?: string;
      brokerName: string;
      accountLogin: string;
      ticket: number;
      symbol: string;
      side: 'BUY' | 'SELL';
      volume: number;
      priceOpen: number;
      priceClose?: number;
      stopLoss?: number;
      takeProfit?: number;
      profit?: number;
      closedAt?: number;
      comment?: string;
      orderType?: string;
      strategyId?: string;
      exitReason?: string;
      source: 'journal' | 'broker';
    }> = [];

    const byAccount = new Map<
      string,
      { accountId: string; brokerName: string; accountLogin: string; displayName?: string; tradeCount: number; realizedProfit: number }
    >();

    let connectedAccounts = 0;
    let currency = '';
    const warnings: string[] = [];

    const journalFilter: Record<string, unknown> = {
      ownerId: new Types.ObjectId(ownerId),
      closedAt: { $exists: true, $ne: null },
    };
    if (accountId) journalFilter.accountId = new Types.ObjectId(accountId);
    const journalClosedAt: Record<string, Date> = {};
    if (closedSince) journalClosedAt.$gte = closedSince;
    if (closedBefore) journalClosedAt.$lt = closedBefore;
    if (Object.keys(journalClosedAt).length > 0) journalFilter.closedAt = journalClosedAt;

    const journalRows = await this.tradeJournals
      .find(journalFilter)
      .sort({ closedAt: -1 })
      .limit(500)
      .lean()
      .exec();
    if (journalRows.length >= 500) warnings.push('App journal results are limited to 500 trades; older trades may be missing.');

    const merged = new Map<string, (typeof trades)[number]>();
    for (const row of journalRows) {
      const accountKey = String(row.accountId);
      const labels = accountMeta.get(accountKey);
      const closedAtMs = row.closedAt ? new Date(row.closedAt).getTime() : 0;
      merged.set(tradeHistoryKey(accountKey, row.ticket), {
        accountId: accountKey,
        displayName: labels?.displayName,
        brokerName: labels?.brokerName ?? '—',
        accountLogin: labels?.accountLogin ?? '—',
        ticket: row.ticket,
        symbol: row.symbol,
        side: row.side,
        volume: row.volume,
        priceOpen: row.entryPrice,
        priceClose: row.exitPrice,
        stopLoss: row.stopLoss,
        takeProfit: row.takeProfit2 ?? row.takeProfit1,
        profit: row.usd,
        closedAt: closedAtMs > 0 ? Math.floor(closedAtMs / 1000) : undefined,
        strategyId: row.strategyId,
        exitReason: row.exitReason,
        source: 'journal',
      });
    }

    await Promise.all(accounts.map(async (account) => {
      if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
        warnings.push(`${account.displayName || account.brokerName} (${account.accountLogin}) is not connected to MT5. Only saved app journal trades are shown for this account.`);
        return;
      }
      connectedAccounts += 1;
      if (!currency && account.currency) currency = account.currency;
      try {
        // A date range needs every trade in it; without one, only the newest `pageSize` are asked for.
        const ranged = Boolean(closedSince || closedBefore);
        const { rows, complete } = ranged
          ? await this.connections.tradeHistoryPages(account.platform, account.terminalId, closedSince ? { since: closedSince.getTime() / 1000 } : {})
          : { rows: await this.connections.tradeHistory(account.platform, account.terminalId, { pageSize }), complete: true };
        const label = `${account.displayName || account.brokerName} (${account.accountLogin})`;
        if (!complete || (!ranged && rows.length >= Math.min(200, Math.max(1, Math.floor(pageSize))))) {
          warnings.push(`MT5 did not send the whole history of ${label}; some older trades may be missing. The account is connected.`);
        }
        if ((closedSince || closedBefore) && rows.some((row) => !row.closedAt)) {
          warnings.push(`Some MT5 trades for ${label} have no close time and cannot be included in the date filter.`);
        }
        let accountProfit = 0;
        let accountTradeCount = 0;
        for (const row of rows) {
          if (!tradeClosedInRange(row.closedAt, closedSince, closedBefore)) continue;
          accountTradeCount += 1;
          const profit = row.profit ?? 0;
          accountProfit += profit;
          const key = tradeHistoryKey(String(account.id), row.ticket);
          const existing = merged.get(key);
          if (existing) {
            if (existing.profit === undefined && row.profit !== undefined) existing.profit = row.profit;
            if (existing.priceClose === undefined && row.priceClose !== undefined) existing.priceClose = row.priceClose;
            if (!existing.closedAt && row.closedAt) existing.closedAt = row.closedAt;
            continue;
          }
          merged.set(key, {
            accountId: String(account.id),
            displayName: account.displayName,
            brokerName: account.brokerName,
            accountLogin: account.accountLogin,
            ticket: row.ticket,
            symbol: row.symbol,
            side: row.side,
            volume: row.volume,
            priceOpen: row.priceOpen,
            priceClose: row.priceClose,
            stopLoss: row.stopLoss,
            takeProfit: row.takeProfit,
            profit: row.profit,
            closedAt: row.closedAt,
            comment: row.comment,
            orderType: row.orderType,
            source: 'broker',
          });
        }
        const key = String(account.id);
        byAccount.set(key, {
          accountId: key,
          displayName: account.displayName,
          brokerName: account.brokerName,
          accountLogin: account.accountLogin,
          tradeCount: accountTradeCount,
          realizedProfit: accountProfit,
        });
      } catch (error) {
        this.logger.warn(
          `Could not load trade history for account ${account.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
        warnings.push(`MT5 history could not be loaded for ${account.displayName || account.brokerName} (${account.accountLogin}). Saved app journal trades may still be shown.`);
      }
    }));

    const tradeList = [...merged.values()].sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
    const totalProfit = tradeList.reduce((sum, row) => sum + (row.profit ?? 0), 0);

    return {
      trades: tradeList,
      warnings,
      summary: {
        totalTrades: tradeList.length,
        totalProfit,
        currency: currency || undefined,
        connectedAccounts,
        byAccount: [...byAccount.values()].sort((a, b) => a.accountLogin.localeCompare(b.accountLogin)),
        ownerId,
        ownerEmail: meta?.ownerEmail,
        fromIst: meta?.fromIst,
        toIst: meta?.toIst,
      },
    };
  }

  async getStatus(ownerId: string, accountId: string) {
    const account = await this.findOwnedWithPassword(ownerId, accountId);
    if (account.keepSession && account.connectionStatus === 'CONNECTED' && account.terminalId) {
      await this.ensureLiveTerminal(account);
    }
    await this.refreshAccountSnapshot(account);
    const row = await this.findOwned(ownerId, accountId);
    return this.toPublicAccount(row);
  }

  /** Health-check an already-connected terminal only — never opens a new MetaRPC session. */
  async reconcileSession(ownerId: string, accountId: string): Promise<BrokerAccountDocument> {
    const row = await this.findOwned(ownerId, accountId);
    if (
      !row.keepSession
      || row.connectionStatus === 'DISCONNECTED'
      || row.connectionStatus === 'CONNECTING'
      || !row.terminalId
      || row.connectionStatus !== 'CONNECTED'
    ) {
      return row;
    }
    const account = await this.findOwnedWithPassword(ownerId, accountId);
    const healthy = await this.isTerminalSessionHealthy(account);
    if (healthy) {
      account.lastCheckedAt = new Date();
      account.lastConnectionError = undefined;
      await account.save();
      return this.findOwned(ownerId, accountId);
    }
    this.logger.warn(`reconcileSession: stale MetaRPC session for ${accountId}; connect manually to restore.`);
    this.forgetTerminal(account);
    account.connectionStatus = 'DISCONNECTED';
    account.keepSession = false;
    account.lastCheckedAt = new Date();
    account.lastConnectionError = 'Terminal session expired; connect again.';
    await account.save();
    getPositionMonitor()?.onAccountDisconnected(accountId);
    return this.findOwned(ownerId, accountId);
  }

  async requireHedgingAccount(ownerId: string, accountId: string): Promise<void> {
    const account = await this.reconcileSession(ownerId, accountId);
    if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      throw new ConflictException('Smart Order requires a connected MT5 hedging account.');
    }
    const summary = await this.connections.accountSummary(account.platform, account.terminalId);
    if (summary.marginMode !== 'HEDGING') {
      throw new ConflictException(
        'Smart Order requires an MT5 hedging account; netting or unknown account mode is not supported.',
      );
    }
  }

  async connect(ownerId: string, accountId: string) {
    const account = await this.findOwnedWithPassword(ownerId, accountId);
    if (account.connectionStatus === 'CONNECTING') {
      throw new ConflictException('A connection attempt is already in progress.');
    }

    if (account.terminalId) {
      try {
        const current = await this.connections.checkConnect(account.platform, account.terminalId);
        account.lastCheckedAt = new Date();
        if (current.isAlive && current.terminalIsConnectedToMtServer) {
          account.connectionStatus = 'CONNECTED';
          account.keepSession = true;
          account.lastConnectionError = undefined;
          await account.save();
          await this.refreshAccountSnapshot(account);
          const live = await this.findOwned(ownerId, accountId);
          if (account.platform === 'MT5') getPositionMonitor()?.onAccountConnected(accountId);
          this.notifyTerminalConnected(ownerId, account, account.terminalId);
          return this.toPublicAccount(live);
        }
        if (current.apiIsAlive) {
          account.connectionStatus = 'DEGRADED';
          account.lastConnectionError = 'Terminal connection state is not ready for retry.';
          await account.save();
          throw new ConflictException('Terminal connection is unresolved; reconcile its status before retrying.');
        }
        account.connectionStatus = 'DISCONNECTED';
        this.forgetTerminal(account);
        await account.save();
      } catch (error) {
        if (!(error instanceof MetaRpcTerminalNotFoundError)) throw error;
        account.connectionStatus = 'DISCONNECTED';
        this.forgetTerminal(account);
        account.lastConnectionError = undefined;
        await account.save();
      }
    }

    const terminalId = account.terminalId;
    const claimedAccount = await this.accounts.findOneAndUpdate(
      {
        _id: account._id,
        ownerId: new Types.ObjectId(ownerId),
        connectionStatus: { $in: ['DISCONNECTED', 'UNKNOWN'] },
      },
      {
        $set: {
          connectionStatus: 'CONNECTING',
          lastConnectionError: undefined,
        },
      },
      { returnDocument: 'after' },
    ).select('+password').exec();
    if (!claimedAccount) {
      throw new ConflictException('Another connection attempt changed this account state.');
    }

    try {
      const password = this.encryption.decrypt(claimedAccount.password);
      const connection = await this.connections.connect({
        platform: claimedAccount.platform,
        terminalId: undefined,
        accountLogin: claimedAccount.accountLogin,
        password,
        serverName: claimedAccount.serverName,
        connectionMode: claimedAccount.connectionMode,
        port: claimedAccount.port,
      });

      const health = await this.connections.checkConnect(claimedAccount.platform, connection.terminalId);
      if (!health.isAlive || !health.terminalIsConnectedToMtServer) {
        try {
          await this.dropTerminal(claimedAccount.platform, connection.terminalId);
        } catch (disconnectError) {
          if (!(disconnectError instanceof MetaRpcTerminalNotFoundError)) throw disconnectError;
        }
        const detail = health.errorMessage?.trim() || 'Terminal did not finish syncing with the broker.';
        throw new BadGatewayException(
          `MetaRPC connected but the broker session is not ready: ${detail}`,
        );
      }

      if (terminalId && terminalId !== connection.terminalId) {
        try {
          await this.dropTerminal(claimedAccount.platform, terminalId);
        } catch (disconnectError) {
          if (!(disconnectError instanceof MetaRpcTerminalNotFoundError)) {
            this.logger.warn(
              `Could not disconnect previous terminal ${terminalId}: ${disconnectError instanceof Error ? disconnectError.message : String(disconnectError)}`,
            );
          }
        }
      }

      claimedAccount.terminalId = connection.terminalId;
      claimedAccount.connectionStatus = 'CONNECTED';
      claimedAccount.keepSession = true;
      claimedAccount.lastCheckedAt = new Date();
      claimedAccount.lastConnectionError = undefined;
      await this.persistTerminalAssignment(claimedAccount);
      await this.refreshAccountSnapshot(claimedAccount);
      const live = await this.findOwned(ownerId, accountId);
      if (claimedAccount.platform === 'MT5') getPositionMonitor()?.onAccountConnected(accountId);
      this.notifyTerminalConnected(ownerId, claimedAccount, connection.terminalId);
      return this.toPublicAccount(live);
    } catch (error) {
      claimedAccount.connectionStatus = error instanceof ServiceUnavailableException ? 'DISCONNECTED' : 'UNKNOWN';
      claimedAccount.lastConnectionError = this.readConnectError(error);
      await claimedAccount.save();
      throw error;
    }
  }

  async remove(ownerId: string, accountId: string) {
    const account = await this.findOwned(ownerId, accountId);
    if (account.connectionStatus === 'CONNECTING') {
      throw new ConflictException('Wait for the connection attempt to finish, then remove this account.');
    }

    if (account.connectionStatus !== 'DISCONNECTED' || account.terminalId) {
      try {
        await this.disconnect(ownerId, accountId);
      } catch (error) {
        this.logger.warn(
          `Disconnect before remove failed for ${accountId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const owner = new Types.ObjectId(ownerId);
    const accountObjectId = account._id;
    await this.autoTradeSessions.deleteMany({ ownerId: owner, accountId: accountObjectId }).exec();
    await this.strategyAssignments.deleteMany({ ownerId: owner, accountId: accountObjectId }).exec();
    await this.accounts.deleteOne({ _id: accountObjectId, ownerId: owner }).exec();
    getTerminalLifecycle()?.onRemoved({ accountId });

    return { ok: true as const, accountId };
  }

  async disconnect(ownerId: string, accountId: string) {
    const account = await this.findOwned(ownerId, accountId);
    if (account.connectionStatus === 'CONNECTING') {
      account.connectionStatus = 'DISCONNECTED';
      account.keepSession = false;
      this.forgetTerminal(account);
      account.lastConnectionError = undefined;
      account.lastCheckedAt = new Date();
      await account.save();
      getTerminalLifecycle()?.onUserDisconnected({ accountId });
      return this.toPublicAccount(account);
    }
    if (account.terminalId && account.connectionStatus !== 'DISCONNECTED') {
      try {
        await this.dropTerminal(account.platform, account.terminalId);
      } catch (error) {
        if (!(error instanceof MetaRpcTerminalNotFoundError)) throw error;
      }
    }
    account.connectionStatus = 'DISCONNECTED';
    account.keepSession = false;
    this.forgetTerminal(account);
    account.lastCheckedAt = new Date();
    await account.save();
    getPositionMonitor()?.onAccountDisconnected(accountId);
    getTerminalLifecycle()?.onUserDisconnected({ accountId });
    return this.toPublicAccount(account);
  }

  /**
   * After MetaRpcUnknownOutcomeError on /OrderSend: read FRESH broker state (read cache bypassed)
   * and return the order the broker created for this idempotency comment, if exactly one matches.
   * Returns undefined when nothing (or more than one order) matches, or the broker cannot be read.
   * Never sends an order.
   */
  async recoverOrderByComment(
    ownerId: string,
    accountId: string,
    criteria: OrderRecoveryCriteria,
  ): Promise<{ ticket: number; pending: boolean } | undefined> {
    const result = await this.lookupOrderByComment(ownerId, accountId, criteria);
    return result.status === 'found' ? { ticket: result.ticket, pending: result.pending } : undefined;
  }

  /**
   * Same lookup as recoverOrderByComment, but says why nothing was returned, so a background
   * reconciler can tell "the broker has no such order" from "the broker could not be read".
   * Never sends an order.
   */
  async lookupOrderByComment(
    ownerId: string,
    accountId: string,
    criteria: OrderRecoveryCriteria,
  ): Promise<
    | { status: 'found'; ticket: number; pending: boolean }
    | { status: 'not_found' | 'ambiguous' | 'unavailable'; reason?: string }
  > {
    let account: BrokerAccountDocument;
    try {
      account = await this.findOwned(ownerId, accountId);
    } catch (error) {
      return { status: 'unavailable', reason: error instanceof Error ? error.message : 'Account not found.' };
    }
    if (!account.terminalId || account.connectionStatus !== 'CONNECTED') {
      return { status: 'unavailable', reason: 'Account is not connected.' };
    }
    this.connections.invalidateTerminalPositionReads(account.platform, account.terminalId);
    try {
      const [positions, pending] = await Promise.all([
        this.connections.listPositions(account.platform, account.terminalId),
        this.connections.listPendingOrders(account.platform, account.terminalId),
      ]);
      const matches = [
        ...findOrdersByComment(positions, criteria).map((row) => ({ ticket: row.ticket, pending: false })),
        ...findOrdersByComment(pending, criteria).map((row) => ({ ticket: row.ticket, pending: true })),
      ];
      if (matches.length > 1) return { status: 'ambiguous' };
      if (matches.length === 1) return { status: 'found', ...matches[0]! };
      return { status: 'not_found' };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Order recovery read failed for ${accountId}: ${reason}`);
      return { status: 'unavailable', reason: reason.slice(0, 200) };
    }
  }

  /**
   * Open positions and pending orders now on one account. Unlike listOpenPositions, throws when the
   * account is not connected or cannot be read, so "nothing open" is never guessed.
   */
  async readLiveOrders(ownerId: string, accountId: string): Promise<{ ticket: number; comment?: string }[]> {
    const account = await this.findOwned(ownerId, accountId);
    if (!account.terminalId || account.connectionStatus !== 'CONNECTED') throw new Error('Account is not connected.');
    this.connections.invalidateTerminalPositionReads(account.platform, account.terminalId);
    const [positions, pending] = await Promise.all([
      this.connections.listPositions(account.platform, account.terminalId),
      this.connections.listPendingOrders(account.platform, account.terminalId),
    ]);
    return [...positions, ...pending].map((row) => ({ ticket: row.ticket, comment: row.comment }));
  }

  /**
   * Broker name for a canonical signal symbol on this account (opt-in mapping; identity when unset).
   * Cached for 30 s; refreshed immediately when the owner edits the mapping.
   */
  async resolveBrokerSymbol(ownerId: string, accountId: string, canonical: string): Promise<string> {
    return resolveBrokerSymbol(canonical, await this.symbolConfig(ownerId, accountId));
  }

  async symbolConfig(ownerId: string, accountId: string): Promise<BrokerSymbolConfig> {
    const cached = this.symbolConfigCache.get(accountId);
    if (cached && Date.now() - cached.at < 30_000) return cached.config;
    if (!isValidObjectId(accountId)) return {};
    let row: { symbolMap?: Record<string, string> | null; symbolSuffix?: string | null } | null;
    try {
      row = await this.accounts
        .findOne({ _id: accountId, ownerId: new Types.ObjectId(ownerId) })
        .select('symbolMap symbolSuffix')
        .lean()
        .exec();
    } catch (error) {
      // Mapping must never block an order: fall back to the canonical symbol (pre-mapping behaviour).
      this.logger.warn(`Symbol map read failed for account ${accountId}; using canonical symbol. ${error instanceof Error ? error.message : ''}`);
      return {};
    }
    const config: BrokerSymbolConfig = { symbolMap: row?.symbolMap, symbolSuffix: row?.symbolSuffix };
    this.symbolConfigCache.set(accountId, { at: Date.now(), config });
    return config;
  }

  /**
   * System path (terminal manager): the MRPC terminal is gone. Same effect as the scheduled monitor
   * finding a dead session. Does not change what the customer asked for (desired state).
   */
  async markSessionLost(accountId: string, reason: string): Promise<void> {
    if (!isValidObjectId(accountId)) return;
    const account = await this.accounts.findById(accountId).exec();
    if (!account) return;
    this.forgetTerminal(account as BrokerAccountDocument);
    account.connectionStatus = 'DISCONNECTED';
    account.keepSession = false;
    account.lastCheckedAt = new Date();
    account.lastConnectionError = reason.slice(0, 240);
    await account.save();
    getPositionMonitor()?.onAccountDisconnected(accountId);
  }

  /** System path (terminal manager): record a healthy check without a full status refresh. */
  async markSessionHealthy(accountId: string): Promise<void> {
    if (!isValidObjectId(accountId)) return;
    await this.accounts.updateOne(
      { _id: new Types.ObjectId(accountId), connectionStatus: 'CONNECTED' },
      { $set: { lastCheckedAt: new Date() }, $unset: { lastConnectionError: 1 } },
    ).exec();
  }

  private notifyTerminalConnected(
    ownerId: string,
    account: Pick<BrokerAccount, 'platform' | 'brokerName' | 'serverName' | 'accountLogin'> & { id: string },
    terminalId: string | undefined,
  ) {
    if (!terminalId) return;
    getTerminalLifecycle()?.onConnected({
      accountId: account.id,
      ownerId,
      terminalId,
      platform: account.platform,
      brokerName: account.brokerName,
      serverName: account.serverName,
      accountLogin: account.accountLogin,
    });
  }

  private static readonly TRADE_DONE_CODE = 10009;
  private static readonly TRADE_NO_CHANGES_CODE = 10025;

  private resolveExecutionType(input: PlaceOrderDto): Mt5ExecutionType {
    if (input.orderType) return input.orderType;
    if (input.side === 'BUY') return 'MARKET_BUY';
    if (input.side === 'SELL') return 'MARKET_SELL';
    throw new BadRequestException('orderType or side is required.');
  }

  private assertOrderPrices(orderType: Mt5ExecutionType, input: PlaceOrderDto) {
    if (needsEntryPrice(orderType) && (input.price === undefined || input.price <= 0)) {
      throw new BadRequestException('Entry price is required for pending and stop orders.');
    }
    if (needsStopLimitPrice(orderType) && (input.stopLimitPrice === undefined || input.stopLimitPrice <= 0)) {
      throw new BadRequestException('Stop-limit price is required for buy/sell stop-limit orders.');
    }
    if (isMarketExecutionType(orderType) && (input.price !== undefined || input.stopLimitPrice !== undefined)) {
      throw new BadRequestException('Market orders must not include entry or stop-limit prices.');
    }
  }

  async placeOrder(
    ownerId: string,
    accountId: string,
    input: PlaceOrderDto,
    retried = false,
  ): Promise<{
    accountId: string;
    symbol: string;
    orderType: Mt5ExecutionType;
    side: 'BUY' | 'SELL';
    execution: Awaited<ReturnType<MetaRpcConnectionService['orderSend']>>;
  }> {
    let account = await this.findOwned(ownerId, accountId);
    if (account.platform === 'MT4') {
      throw new BadRequestException('Market orders are supported for connected MT5 accounts only.');
    }
    // Daily profit lock hit: every source (manual, multi, Telegram, Fusion, auto-trade) is refused before sending.
    const locked = retried ? null : profitLockBlocksNewOrder(account);
    if (locked) throw new ConflictException(locked);
    // Symbol switched off by the owner or this customer: every source is refused before sending.
    if (!retried) await this.symbolAccess?.assertTradeAllowed(ownerId, input.symbol);
    if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      try {
        account = await this.reconcileSession(ownerId, accountId);
      } catch (error) {
        this.logger.warn(
          `placeOrder reconcile failed account=${accountId}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
    if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      this.logger.warn(
        `placeOrder blocked account=${accountId} status=${account.connectionStatus} terminalId=${account.terminalId ?? 'none'}`,
      );
      throw new ConflictException('Connect this broker account before placing an order.');
    }

    const orderType = this.resolveExecutionType(input);
    this.assertOrderPrices(orderType, input);
    if (!(input.stopLoss > 0)) {
      throw new BadRequestException('Stop loss is required for every order.');
    }
    const side = executionSideLabel(orderType);

    try {
      await this.newsRisk.assertOrderAllowed({
        ownerId,
        accountId,
        symbol: input.symbol.trim(),
        comment: input.comment?.trim() || MANUAL_TRADE_ORDER_COMMENT,
        newsRiskOverride: input.newsRiskOverride,
      });
    } catch (error) {
      if (error instanceof NewsBlockedException) {
        throw new ConflictException(error.message);
      }
      throw error;
    }

    try {
      const execution = await this.connections.orderSend(account.platform, account.terminalId, {
        symbol: input.symbol.trim(),
        operation: MT5_METARPC_OPERATION[orderType],
        volume: input.volume,
        price: needsEntryPrice(orderType) ? input.price : undefined,
        stopLimitPrice: needsStopLimitPrice(orderType) ? input.stopLimitPrice : undefined,
        stopLoss: input.stopLoss,
        takeProfit: input.takeProfit,
        comment: input.comment?.trim() || MANUAL_TRADE_ORDER_COMMENT,
      });

      if (execution.returnedCode !== BrokerAccountService.TRADE_DONE_CODE) {
        throw new BadGatewayException(
          execution.returnedStringCode
            ? `The broker rejected the order (${execution.returnedStringCode}).`
            : `The broker rejected the order (code ${execution.returnedCode}).`,
        );
      }

      this.connections.invalidateTerminalReads(account.platform, account.terminalId);
      getPositionMonitor()?.onTradeActivity(ownerId, accountId, 'order-placed');
      return {
        accountId: account.id,
        symbol: input.symbol.trim(),
        orderType,
        side,
        execution,
      };
    } catch (error) {
      if (error instanceof MetaRpcTerminalNotFoundError) {
        account.connectionStatus = 'DISCONNECTED';
        account.keepSession = false;
        this.forgetTerminal(account);
        account.lastConnectionError = 'Terminal session expired; connect again.';
        await account.save();
        getPositionMonitor()?.onAccountDisconnected(accountId);
        throw new ConflictException('Terminal session expired; connect this account again.');
      }
      if (error instanceof BadGatewayException || error instanceof ConflictException) throw error;
      if (error instanceof Error && error.message.includes('MT5 accounts only')) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  private readonly symbolValueCache = new Map<string, { at: number; value: LossGuardSymbolValue | null }>();

  /**
   * Tick size / tick value (account currency per lot) for the loss guard's dollar mode. Cached 10 minutes
   * (1 minute when unknown). Null when the broker gave no specification, except for gold, whose fixed
   * defaults (0.01 tick = $1 per lot) are standard. The guard does nothing on a null value.
   */
  async symbolMoneyValue(ownerId: string, accountId: string, symbol: string): Promise<LossGuardSymbolValue | null> {
    const account = await this.findOwned(ownerId, accountId);
    if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) return null;
    // Idempotent: a broker name (position symbol) stays as is; a canonical name (auto-trade) gets the map/suffix.
    const brokerSymbol = resolveBrokerSymbol(symbol, { symbolMap: account.symbolMap, symbolSuffix: account.symbolSuffix });
    const key = `${account.terminalId}:${brokerSymbol}`;
    const hit = this.symbolValueCache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < (hit.value ? 600_000 : 60_000)) return hit.value;
    let value: LossGuardSymbolValue | null = null;
    try {
      const spec = await this.connections.symbolSpecification(account.platform, account.terminalId, brokerSymbol);
      const gold = /XAU|GOLD/i.test(brokerSymbol);
      if ((spec.source !== 'fallback' || gold) && spec.tickSize > 0 && spec.tickValue > 0) {
        value = { tickSize: spec.tickSize, tickValue: spec.tickValue };
      }
    } catch (error) {
      this.logger.warn(`Symbol value for ${brokerSymbol}: ${error instanceof Error ? error.message.slice(0, 100) : String(error)}`);
    }
    this.symbolValueCache.set(key, { at: now, value });
    return value;
  }

  async placeOrdersBulk(ownerId: string, input: PlaceBulkOrdersDto) {
    const startedAt = Date.now();
    const rows = await this.accounts.find({ ownerId: new Types.ObjectId(ownerId) }).exec();
    let targets = rows.filter(
      (row) => row.platform === 'MT5' && row.connectionStatus === 'CONNECTED' && row.terminalId,
    );
    if (input.accountIds?.length) {
      const wanted = new Set(input.accountIds.map((id) => id.trim()));
      targets = targets.filter((row) => wanted.has(String(row.id)));
    }
    if (targets.length === 0) {
      throw new BadRequestException('No connected MT5 accounts match this request. Connect terminals first.');
    }

    const volumeByAccount = new Map(
      (input.accountVolumes ?? []).map((row) => [row.accountId.trim(), row.volume]),
    );
    const baseOrder: Omit<PlaceOrderDto, 'volume'> & { volume?: number } = {
      symbol: input.symbol,
      orderType: input.orderType,
      side: input.side,
      price: input.price,
      stopLimitPrice: input.stopLimitPrice,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
      comment: input.comment,
    };
    const probeVolume = input.volume;
    const resolvedType = this.resolveExecutionType({ ...baseOrder, volume: probeVolume });

    const outcomes = await Promise.all(
      targets.map(async (account) => {
        const accountId = String(account.id);
        const volume = volumeByAccount.get(accountId) ?? input.volume;
        try {
          const placed = await this.placeOrder(ownerId, accountId, { ...baseOrder, volume });
          return {
            accountId,
            displayName: account.displayName,
            brokerName: account.brokerName,
            accountLogin: account.accountLogin,
            ok: true as const,
            symbol: placed.symbol,
            orderType: placed.orderType,
            side: placed.side,
            execution: placed.execution,
          };
        } catch (error) {
          const message =
            error instanceof BadGatewayException ||
            error instanceof ConflictException ||
            error instanceof BadRequestException
              ? error.message
              : error instanceof Error
                ? error.message
                : 'Order failed';
          return {
            accountId,
            displayName: account.displayName,
            brokerName: account.brokerName,
            accountLogin: account.accountLogin,
            ok: false as const,
            message,
          };
        }
      }),
    );

    return {
      elapsedMs: Date.now() - startedAt,
      parallel: true,
      symbol: baseOrder.symbol.trim(),
      orderType: resolvedType,
      side: executionSideLabel(resolvedType),
      volume: probeVolume,
      perAccountVolumes: input.accountVolumes?.length
        ? Object.fromEntries(volumeByAccount.entries())
        : undefined,
      outcomes,
    };
  }

  async closePositionsBulk(ownerId: string, input: ClosePositionsBulkDto) {
    const startedAt = Date.now();
    if (input.volume !== undefined && input.volume > 0 && input.volumePercent !== undefined && input.volumePercent > 0) {
      throw new BadRequestException('Use either volume or volumePercent for bulk close, not both.');
    }
    const slippage = input.slippage ?? 30;
    const snapshot = await this.listOpenPositions(ownerId, undefined, { includeAccountSummary: false });
    let positions = snapshot.positions;
    if (input.accountIds?.length) {
      const wanted = new Set(input.accountIds.map((id) => id.trim()));
      positions = positions.filter((row) => wanted.has(row.accountId));
    }
    if (input.tickets !== undefined) {
      const wantedTickets = new Set(input.tickets);
      positions = positions.filter((row) => wantedTickets.has(row.ticket));
    }
    if (positions.length === 0) {
      throw new BadRequestException('No open positions to close on the selected accounts.');
    }

    const outcomes = await Promise.all(
      positions.map(async (row) => {
        try {
          let closeVolume = 0;
          if (input.volumePercent !== undefined && input.volumePercent > 0) {
            try {
              const target = Math.max(0.01, Math.round(row.volume * input.volumePercent * 100) / 100);
              closeVolume = normalizeCloseVolume(target, row.volume);
            } catch (error) {
              return {
                accountId: row.accountId,
                brokerName: row.brokerName,
                accountLogin: row.accountLogin,
                ticket: row.ticket,
                symbol: row.symbol,
                side: row.side,
                ok: false as const,
                message: error instanceof Error ? error.message : 'Invalid close volume.',
              };
            }
          } else if (input.volume !== undefined && input.volume > 0) {
            try {
              closeVolume = normalizeCloseVolume(input.volume, row.volume);
            } catch (error) {
              return {
                accountId: row.accountId,
                brokerName: row.brokerName,
                accountLogin: row.accountLogin,
                ticket: row.ticket,
                symbol: row.symbol,
                side: row.side,
                ok: false as const,
                message: error instanceof Error ? error.message : 'Invalid close volume.',
              };
            }
          }
          const closed = await this.closePosition(ownerId, row.accountId, {
            ticket: row.ticket,
            volume: closeVolume,
            slippage,
          });
          return {
            accountId: row.accountId,
            brokerName: row.brokerName,
            accountLogin: row.accountLogin,
            ticket: row.ticket,
            symbol: row.symbol,
            side: row.side,
            ok: true as const,
            execution: closed.execution,
          };
        } catch (error) {
          const message =
            error instanceof BadGatewayException ||
            error instanceof ConflictException ||
            error instanceof BadRequestException
              ? error.message
              : error instanceof Error
                ? error.message
                : 'Close failed';
          return {
            accountId: row.accountId,
            brokerName: row.brokerName,
            accountLogin: row.accountLogin,
            ticket: row.ticket,
            symbol: row.symbol,
            side: row.side,
            ok: false as const,
            message,
          };
        }
      }),
    );

    return {
      elapsedMs: Date.now() - startedAt,
      parallel: true,
      requested: positions.length,
      outcomes,
    };
  }

  async modifyPositionsBulk(ownerId: string, input: ModifyPositionsBulkDto) {
    if (input.stopLoss === undefined && input.takeProfit === undefined) {
      throw new BadRequestException('Provide stopLoss and/or takeProfit for bulk modify.');
    }

    const startedAt = Date.now();
    const snapshot = await this.listOpenPositions(ownerId, undefined, { includeAccountSummary: false });
    let positions = snapshot.positions;
    if (input.accountIds?.length) {
      const wanted = new Set(input.accountIds.map((id) => id.trim()));
      positions = positions.filter((row) => wanted.has(row.accountId));
    }
    if (input.tickets !== undefined) {
      const wantedTickets = new Set(input.tickets);
      positions = positions.filter((row) => wantedTickets.has(row.ticket));
    }
    if (positions.length === 0) {
      throw new BadRequestException('No open positions to modify on the selected accounts.');
    }

    const outcomes = await Promise.all(
      positions.map(async (row) => {
        try {
          const modified = await this.modifyOrder(ownerId, row.accountId, {
            ticket: row.ticket,
            stopLoss: input.stopLoss,
            takeProfit: input.takeProfit,
          });
          return {
            accountId: row.accountId,
            brokerName: row.brokerName,
            accountLogin: row.accountLogin,
            ticket: row.ticket,
            symbol: row.symbol,
            side: row.side,
            ok: true as const,
            execution: modified.execution,
          };
        } catch (error) {
          const message =
            error instanceof BadGatewayException ||
            error instanceof ConflictException ||
            error instanceof BadRequestException
              ? error.message
              : error instanceof Error
                ? error.message
                : 'Modify failed';
          return {
            accountId: row.accountId,
            brokerName: row.brokerName,
            accountLogin: row.accountLogin,
            ticket: row.ticket,
            symbol: row.symbol,
            side: row.side,
            ok: false as const,
            message,
          };
        }
      }),
    );

    return {
      elapsedMs: Date.now() - startedAt,
      parallel: true,
      requested: positions.length,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
      outcomes,
    };
  }

  async symbolQuote(ownerId: string, accountId: string, symbol: string) {
    let account = await this.findOwned(ownerId, accountId);
    if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      try {
        account = await this.reconcileSession(ownerId, accountId);
      } catch (error) {
        this.logger.warn(
          `symbolQuote reconcile failed account=${accountId}: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
    if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      throw new ConflictException('Connect this broker account before requesting a quote.');
    }
    return this.connections.symbolInfoTick(account.platform, account.terminalId, symbol.trim());
  }

  /** Pending: volume 0 removes order. Open position: volume 0 closes full size. */
  async cancelOrCloseByTicket(ownerId: string, accountId: string, ticket: number) {
    return this.closePosition(ownerId, accountId, { ticket, volume: 0, slippage: 30 });
  }

  async cancelPendingOrders(ownerId: string, accountId: string) {
    const snapshot = await this.listPendingOrders(ownerId, accountId);
    const orders = snapshot.orders;
    const outcomes = await Promise.all(orders.map(async (order) => {
      try {
        const canceled = await this.cancelOrCloseByTicket(ownerId, accountId, order.ticket);
        return { ticket: order.ticket, symbol: order.symbol, ok: true as const, execution: canceled.execution };
      } catch (error) {
        return {
          ticket: order.ticket,
          symbol: order.symbol,
          ok: false as const,
          message: error instanceof Error ? error.message : 'Could not delete pending order.',
        };
      }
    }));
    return {
      accountId,
      requested: orders.length,
      canceled: outcomes.filter((outcome) => outcome.ok).length,
      outcomes,
    };
  }

  async cancelPendingOrdersBulk(ownerId: string, input: CancelPendingBulkDto = {}) {
    const startedAt = Date.now();
    const snapshot = await this.listPendingOrders(ownerId);
    let orders = snapshot.orders;
    if (input.accountIds?.length) {
      const wanted = new Set(input.accountIds.map((id) => id.trim()));
      orders = orders.filter((row) => wanted.has(row.accountId));
    }
    if (orders.length === 0) {
      throw new BadRequestException('No pending orders to cancel on the selected accounts.');
    }
    const accountIds = [...new Set(orders.map((row) => row.accountId))];
    const perAccount = await Promise.all(accountIds.map((accountId) => this.cancelPendingOrders(ownerId, accountId)));
    const outcomes = perAccount.flatMap((row) =>
      row.outcomes.map((outcome) => ({
        accountId: row.accountId,
        ...outcome,
      })),
    );
    return {
      elapsedMs: Date.now() - startedAt,
      requested: orders.length,
      canceled: outcomes.filter((row) => row.ok).length,
      outcomes,
    };
  }

  async closePosition(
    ownerId: string,
    accountId: string,
    input: { ticket: number; volume?: number; slippage?: number },
    retried = false,
  ): Promise<{ accountId: string; ticket: number; execution: Awaited<ReturnType<MetaRpcConnectionService['orderClose']>> }> {
    const account = await this.findOwned(ownerId, accountId);
    if (account.platform === 'MT4') {
      throw new BadRequestException('Closing positions is supported for connected MT5 accounts only.');
    }
    if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      throw new ConflictException('Connect this broker account before closing a position.');
    }

    let closeVolume = input.volume ?? 0;
    if (closeVolume > 0) {
      const openRows = await this.connections.listPositions(account.platform, account.terminalId);
      const open = openRows.find((row) => row.ticket === input.ticket);
      if (!open) {
        throw new NotFoundException('This position is no longer open on the terminal.');
      }
      try {
        closeVolume = normalizeCloseVolume(closeVolume, open.volume);
      } catch (error) {
        throw new BadRequestException(error instanceof Error ? error.message : 'Invalid close volume.');
      }
    }

    try {
      const execution = await this.connections.orderClose(account.platform, account.terminalId, {
        ticket: input.ticket,
        volume: closeVolume,
        slippage: input.slippage ?? 30,
      });

      if (execution.returnedCode !== BrokerAccountService.TRADE_DONE_CODE) {
        throw new BadGatewayException(
          execution.returnedStringCode
            ? `The broker rejected the close (${execution.returnedStringCode}).`
            : `The broker rejected the close (code ${execution.returnedCode}).`,
        );
      }

      this.connections.invalidateTerminalReads(account.platform, account.terminalId);
      getPositionMonitor()?.onTradeActivity(ownerId, accountId, 'position-closed');
      return { accountId: account.id, ticket: input.ticket, execution };
    } catch (error) {
      if (error instanceof MetaRpcTerminalNotFoundError) {
        account.connectionStatus = 'DISCONNECTED';
        account.keepSession = false;
        this.forgetTerminal(account);
        account.lastConnectionError = 'Terminal session expired; connect again.';
        await account.save();
        getPositionMonitor()?.onAccountDisconnected(accountId);
        throw new ConflictException('Terminal session expired; connect this account again.');
      }
      if (error instanceof MetaRpcUnknownOutcomeError && closeVolume === 0) {
        // Never resend a close. Read fresh broker state: if the ticket is gone, the close went through.
        const recovered = await this.confirmFullCloseAfterUnknownOutcome(account.platform, account.terminalId, input.ticket);
        if (recovered) {
          getPositionMonitor()?.onTradeActivity(ownerId, accountId, 'position-closed');
          return {
            accountId: account.id,
            ticket: input.ticket,
            execution: { returnedCode: BrokerAccountService.TRADE_DONE_CODE, returnedStringCode: 'CONFIRMED_BY_POSITION_LOOKUP' },
          };
        }
      }
      if (error instanceof BadGatewayException || error instanceof ConflictException) throw error;
      throw error;
    }
  }

  /** Delay before the broker-state lookup that follows an unknown close outcome (tests set 0). */
  closeRecoveryDelayMs = 1_500;

  /**
   * True only when a fresh position read succeeds and the ticket is no longer open.
   * Any doubt (still open, read failed) returns false so the caller surfaces the unknown outcome.
   */
  private async confirmFullCloseAfterUnknownOutcome(platform: BrokerPlatform, terminalId: string, ticket: number) {
    if (this.closeRecoveryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.closeRecoveryDelayMs));
    try {
      this.connections.invalidateTerminalReads(platform, terminalId);
      const rows = await this.connections.listPositions(platform, terminalId);
      const stillOpen = rows.some((row) => row.ticket === ticket);
      if (stillOpen) return false;
      this.connections.invalidateTerminalReads(platform, terminalId);
      this.logger.warn(`Close of ticket ${ticket} had an unknown outcome; position lookup shows it closed.`);
      return true;
    } catch {
      return false;
    }
  }

  async modifyOrder(
    ownerId: string,
    accountId: string,
    input: ModifyOrderDto,
    retried = false,
  ): Promise<{
    accountId: string;
    ticket: number;
    execution: Awaited<ReturnType<MetaRpcConnectionService['orderModify']>>;
  }> {
    if (
      input.price === undefined &&
      input.stopLoss === undefined &&
      input.takeProfit === undefined
    ) {
      throw new BadRequestException('Provide at least one of price, stopLoss, or takeProfit to modify.');
    }

    const account = await this.findOwned(ownerId, accountId);
    if (account.platform === 'MT4') {
      throw new BadRequestException('Modifying orders is supported for connected MT5 accounts only.');
    }
    if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      throw new ConflictException('Connect this broker account before modifying an order.');
    }

    try {
      const execution = await this.connections.orderModify(account.platform, account.terminalId, {
        ticket: Math.floor(input.ticket),
        price: input.price,
        stopLoss: input.stopLoss,
        takeProfit: input.takeProfit,
      });

      if (
        execution.returnedCode !== BrokerAccountService.TRADE_DONE_CODE &&
        execution.returnedCode !== BrokerAccountService.TRADE_NO_CHANGES_CODE
      ) {
        throw new BadGatewayException(
          execution.returnedStringCode
            ? `The broker rejected the modify (${execution.returnedStringCode}).`
            : `The broker rejected the modify (code ${execution.returnedCode}).`,
        );
      }

      this.connections.invalidateTerminalReads(account.platform, account.terminalId);
      getPositionMonitor()?.onTradeActivity(ownerId, accountId, 'order-modified');
      return { accountId: account.id, ticket: input.ticket, execution };
    } catch (error) {
      if (error instanceof MetaRpcTerminalNotFoundError) {
        account.connectionStatus = 'DISCONNECTED';
        account.keepSession = false;
        this.forgetTerminal(account);
        account.lastConnectionError = 'Terminal session expired; connect again.';
        await account.save();
        getPositionMonitor()?.onAccountDisconnected(accountId);
        throw new ConflictException('Terminal session expired; connect this account again.');
      }
      if (error instanceof BadGatewayException || error instanceof ConflictException) throw error;
      throw error;
    }
  }

  async monitorConnectedAccounts() {
    const accounts = await this.accounts
      .find({ keepSession: true })
      .select('+password')
      .limit(100)
      .exec();

    const manySessions = accounts.length > 6;
    const monitorFreshMs = 90_000;
    const staggerMs = manySessions ? 200 : 0;

    for (const account of accounts) {
      if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) continue;
      const checkedAt = account.lastCheckedAt?.getTime() ?? 0;
      if (checkedAt > 0 && Date.now() - checkedAt < monitorFreshMs) {
        continue;
      }
      try {
        await this.ensureLiveTerminal(account as BrokerAccountDocument);
      } catch (error) {
        this.logger.warn(
          `Could not keep broker session for ${account.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (staggerMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, staggerMs));
      }
    }
  }

  /** Ping an active MetaRPC terminal; mark disconnected when the session is gone (no background re-login). */
  private async ensureLiveTerminal(account: BrokerAccountDocument): Promise<boolean> {
    if (!account.keepSession || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      return false;
    }
    try {
      const health = await this.connections.checkConnect(account.platform, account.terminalId);
      account.lastCheckedAt = new Date();
      if (health.isAlive && health.terminalIsConnectedToMtServer) {
        account.lastConnectionError = undefined;
        await account.save();
        return true;
      }
      this.logger.warn(`Broker terminal ${account.terminalId} is not healthy; marking disconnected.`);
      this.forgetTerminal(account);
    } catch (error) {
      if (!(error instanceof MetaRpcTerminalNotFoundError)) {
        account.lastCheckedAt = new Date();
        account.lastConnectionError = 'Temporary health check failure; session kept.';
        await account.save();
        return true;
      }
      this.forgetTerminal(account);
    }
    account.connectionStatus = 'DISCONNECTED';
    account.keepSession = false;
    account.lastCheckedAt = new Date();
    if (!account.lastConnectionError?.trim()) {
      account.lastConnectionError = 'Terminal session expired; connect again.';
    }
    await account.save();
    getPositionMonitor()?.onAccountDisconnected(String(account.id));
    return false;
  }

  private async isTerminalSessionHealthy(account: BrokerAccountDocument): Promise<boolean> {
    if (account.platform !== 'MT5' || !account.terminalId) return false;
    try {
      const health = await this.connections.checkConnect(account.platform, account.terminalId);
      return health.isAlive === true && health.terminalIsConnectedToMtServer === true;
    } catch (error) {
      if (error instanceof MetaRpcTerminalNotFoundError) return false;
      return false;
    }
  }

  private async mapWithConcurrency<T, R>(
    items: T[],
    concurrency: number,
    mapper: (item: T) => Promise<R>,
  ): Promise<R[]> {
    if (items.length === 0) return [];
    const limit = Math.max(1, concurrency);
    const results = new Array<R>(items.length);
    let nextIndex = 0;
    const worker = async () => {
      while (true) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) return;
        results[index] = await mapper(items[index]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
    return results;
  }

  private async findOwned(ownerId: string, accountId: string): Promise<BrokerAccountDocument> {
    if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
    const account = await this.accounts
      .findOne({ _id: accountId, ownerId: new Types.ObjectId(ownerId) })
      .exec();
    if (!account) throw new NotFoundException('Broker account not found.');
    return account as BrokerAccountDocument;
  }

  private async findOwnedWithPassword(ownerId: string, accountId: string): Promise<BrokerAccountDocument> {
    if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
    const account = await this.accounts
      .findOne({ _id: accountId, ownerId: new Types.ObjectId(ownerId) })
      .select('+password')
      .exec();
    if (!account) throw new NotFoundException('Broker account not found.');
    return account as BrokerAccountDocument;
  }

  private async refreshAccountSnapshot(account: BrokerAccountDocument): Promise<BrokerAccountDocument> {
    if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      return account;
    }
    try {
      const summary = await this.connections.accountSummary(account.platform, account.terminalId);
      if (summary.balance !== undefined) account.balance = summary.balance;
      if (summary.equity !== undefined) account.equity = summary.equity;
      if (summary.margin !== undefined) account.margin = summary.margin;
      if (summary.freeMargin !== undefined) account.freeMargin = summary.freeMargin;
      const currency = summary.currency?.trim();
      if (currency) account.currency = currency.slice(0, 8).toUpperCase();
      account.lastCheckedAt = new Date();
      await account.save();
    } catch (error) {
      this.logger.warn(
        `Account summary sync failed for ${account.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return account;
  }

  async resolveAccountLabel(ownerId: string, accountId: string): Promise<string> {
    try {
      const account = await this.findOwned(ownerId, accountId);
      return (
        account.displayName?.trim() ||
        account.brokerName?.trim() ||
        (account.accountLogin ? `Login ${account.accountLogin}` : 'Broker account')
      );
    } catch {
      return 'Broker account';
    }
  }

  /**
   * Sum closed-trade profit from MT5 history since `closedSince` (IST calendar filtering).
   * Returns null when the account is not connected — caller may fall back to app journal.
   */
  async sumClosedProfitUsdSince(
    ownerId: string,
    accountId: string,
    closedSince: Date,
    closedBefore?: Date,
  ): Promise<number | null> {
    const account = await this.findOwned(ownerId, accountId);
    if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      return null;
    }
    try {
      const rows = await this.connections.tradeHistory(account.platform, account.terminalId, { pageSize: 300 });
      return roundBrokerUsd(
        rows
          .filter((row) => tradeClosedInRange(row.closedAt, closedSince, closedBefore))
          .reduce((sum, row) => sum + (row.profit ?? 0), 0),
      );
    } catch (error) {
      this.logger.warn(
        `Closed P&L history failed for ${accountId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** Profit of each closed trade in the account's MT5 history, by ticket. Empty when the account is not connected. */
  async closedTradeProfits(ownerId: string, accountId: string): Promise<Map<number, number>> {
    const account = await this.findOwned(ownerId, accountId);
    if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) return new Map();
    const rows = await this.connections.tradeHistory(account.platform, account.terminalId, { pageSize: 200 });
    const profits = new Map<number, number>();
    for (const row of rows) {
      if ((row.closedAt ?? 0) > 0 && row.profit !== undefined) profits.set(row.ticket, roundBrokerUsd((profits.get(row.ticket) ?? 0) + row.profit));
    }
    return profits;
  }

  async findClosedHistoryTicket(
    ownerId: string,
    accountId: string,
    ticket: number,
  ): Promise<{ price: number; profit?: number } | undefined> {
    try {
      const account = await this.findOwned(ownerId, accountId);
      if (!account.terminalId) return undefined;
      const rows = await this.connections.tradeHistory(account.platform, account.terminalId, { pageSize: 120 });
      const row = rows.find((r) => r.ticket === ticket && (r.closedAt ?? 0) > 0);
      if (!row) return undefined;
      return { price: row.priceOpen, profit: row.profit };
    } catch {
      return undefined;
    }
  }

  private toPublicAccount(account: BrokerAccountDocument) {
    return {
      id: account.id,
      platform: account.platform,
      displayName: account.displayName,
      brokerName: account.brokerName,
      serverName: account.serverName,
      accountLogin: account.accountLogin,
      connectionMode: account.connectionMode,
      port: account.port,
      connectionStatus: account.connectionStatus,
      terminalId: account.terminalId,
      lastCheckedAt: account.lastCheckedAt,
      lastConnectionError: account.lastConnectionError,
      enabled: account.enabled ?? true,
      tradingMode: account.tradingMode ?? 'PAPER_TRADING',
      liveTradingEnabled: account.liveTradingEnabled ?? false,
      tradingAllowed: account.tradingAllowed ?? false,
      balance: account.balance,
      equity: account.equity,
      margin: account.margin,
      freeMargin: account.freeMargin,
      currency: account.currency,
      dailyMinProfitUsd: Number(account.dailyMinProfitUsd) || 0,
      dailyMinProfitApproachUsd: Number(account.dailyMinProfitApproachUsd) || 0,
      dailyProfitLockGivebackPct: normalizeProfitLockGivebackPct(account.dailyProfitLockGivebackPct),
      dailyProfitLockKeepTrading: account.dailyProfitLockKeepTrading === true,
      dailyMinProfitGate: account.dailyMinProfitGate ?? null,
      symbolMap: account.symbolMap ?? {},
      symbolSuffix: account.symbolSuffix ?? null,
      createdAt: account.get('createdAt'),
      updatedAt: account.get('updatedAt'),
    };
  }

  private tradingState(account: BrokerAccountDocument): AccountTradingState {
    return {
      enabled: account.enabled ?? true,
      tradingMode: account.tradingMode ?? 'PAPER_TRADING',
      liveTradingEnabled: account.liveTradingEnabled ?? false,
      tradingAllowed: account.tradingAllowed ?? false,
    };
  }

  private controlLog(accountId: string, state: AccountTradingState): string {
    return `account_controls accountId=${accountId} enabled=${state.enabled} tradingMode=${state.tradingMode} liveTradingEnabled=${state.liveTradingEnabled} tradingAllowed=${state.tradingAllowed}`;
  }

  private async dropTerminal(platform: BrokerPlatform, terminalId: string) {
    this.streams.closeTerminal(terminalId);
    await this.connections.disconnect(platform, terminalId);
  }

  async listManualProfitProtect(ownerId: string) {
    const rows = await this.accounts
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .select('_id displayName brokerName accountLogin connectionStatus manualProfitProtect')
      .sort({ createdAt: -1 })
      .exec();
    return {
      accounts: rows.map((row) => ({
        accountId: String(row.id),
        displayName: row.displayName,
        brokerName: row.brokerName,
        accountLogin: row.accountLogin,
        connectionStatus: row.connectionStatus,
        profitProtect: row.manualProfitProtect ?? null,
      })),
    };
  }

  async setManualProfitProtectBulk(ownerId: string, input: ManualProfitProtectBulkDto) {
    const settings = normalizeProfitProtectSettings(
      input.profitProtect as Partial<TelegramAccountProfitProtectSettings>,
    );
    const updated: string[] = [];
    for (const accountId of input.accountIds) {
      const account = await this.findOwned(ownerId, accountId);
      // A client that does not send the per-symbol re-entry SL (older app) keeps the stored list.
      const kept = settings.reEntrySlBySymbol
        ?? normalizeReentrySlRows((account.manualProfitProtect as { reEntrySlBySymbol?: unknown } | undefined)?.reEntrySlBySymbol);
      account.manualProfitProtect = { ...settings, ...(kept ? { reEntrySlBySymbol: kept } : {}) } as unknown as Record<string, unknown>;
      await account.save();
      updated.push(String(account.id));
    }
    return { updated: updated.length, accountIds: updated, profitProtect: settings };
  }

  private forgetTerminal(account: { terminalId?: string; id?: string }) {
    if (account.terminalId) {
      this.streams.closeTerminal(account.terminalId);
      if (account.id) getTerminalLifecycle()?.onReleased({ accountId: account.id, terminalId: account.terminalId });
    }
    account.terminalId = undefined;
  }

  /** Unique index on terminalId — drop stale links on other broker account rows first. */
  private async detachTerminalFromOtherAccounts(terminalId: string, keepAccountId: string): Promise<number> {
    const trimmed = terminalId.trim();
    if (!trimmed) return 0;
    const keepOid = new Types.ObjectId(keepAccountId);
    const result = await this.accounts
      .updateMany(
        {
          terminalId: trimmed,
          _id: { $ne: keepOid },
        },
        {
          $unset: { terminalId: '' },
          $set: {
            connectionStatus: 'DISCONNECTED',
            keepSession: false,
            lastConnectionError: 'MetaRPC session moved to another broker account record.',
            lastCheckedAt: new Date(),
          },
        },
      )
      .exec();
    if (result.modifiedCount > 0) {
      this.logger.warn(
        `Detached terminal ${trimmed} from ${result.modifiedCount} other broker account row(s); kept ${keepAccountId}.`,
      );
    }
    return result.modifiedCount;
  }

  private async persistTerminalAssignment(account: BrokerAccountDocument): Promise<void> {
    const terminalId = account.terminalId?.trim();
    if (!terminalId) {
      await account.save();
      return;
    }
    const accountId = String(account.id ?? account._id);
    await this.detachTerminalFromOtherAccounts(terminalId, accountId);
    try {
      await account.save();
    } catch (error) {
      if (!this.isDuplicateKey(error)) throw error;
      await this.detachTerminalFromOtherAccounts(terminalId, accountId);
      await account.save();
    }
  }

  private readConnectError(error: unknown): string {
    if (error instanceof BadGatewayException || error instanceof BadRequestException) {
      const response = error.getResponse();
      if (typeof response === 'string') return response.slice(0, 240);
      if (typeof response === 'object' && response && 'message' in response) {
        const message = (response as { message?: string | string[] }).message;
        return (Array.isArray(message) ? message.join(' ') : message ?? error.message).slice(0, 240);
      }
    }
    if (error instanceof ConflictException) {
      const response = error.getResponse();
      if (typeof response === 'string') return response.slice(0, 240);
    }
    if (error instanceof ServiceUnavailableException) {
      return 'MetaRPC is unavailable. Check META_RPC_API_KEY and network.';
    }
    return error instanceof Error ? error.message.slice(0, 240) : 'Connection could not be confirmed.';
  }

  private isDuplicateKey(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
  }
}

function tradeHistoryKey(accountId: string, ticket: number): string {
  return `${accountId}:${ticket}`;
}

function roundBrokerUsd(value: number): number {
  return Math.round(value * 100) / 100;
}

function tradeClosedInRange(closedAt?: number, since?: Date, before?: Date): boolean {
  if (!since && !before) return true;
  if (!closedAt) return false;
  const ms = closedAt * 1000;
  if (since && ms < since.getTime()) return false;
  if (before && ms >= before.getTime()) return false;
  return true;
}