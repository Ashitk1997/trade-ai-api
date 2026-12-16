import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { TelegramAuthService } from './telegram-auth.service';
import { TelegramGroupDiscoveryService } from './telegram-group-discovery.service';
import { TelegramHistoryImportService } from './telegram-history-import.service';
import { TelegramGroupListenerService } from './telegram-group-listener.service';
import { TelegramGroupMessageForwardService } from './telegram-group-message-forward.service';
import type { TelegramMessageForwardDto } from './dto/telegram-group-signals.dto';
import { TelegramIngestedSignal } from './schemas/telegram-ingested-signal.schema';
import { TelegramMonitoredGroup } from './schemas/telegram-monitored-group.schema';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import { istPeriodStart } from '../auto-trade/trade-journal.service';
import {
  normalizeAutoTradeAccountRows,
  resolveTelegramAutoTradeTargets,
  syncLegacySmartOrdersFromAccountRows,
} from './telegram-auto-trade-targets.util';
import { TelegramSignalsExportDto } from './dto/telegram-group-signals.dto';
import { resolveTelegramExportDateRange } from './telegram-export-range.util';
import { buildTelegramSignalsXlsx } from './telegram-signals-xlsx.util';
import {
  canonicalTelegramStorageChatId,
  dedupeTelegramGroupListRows,
  telegramChatIdAliases,
  telegramChatIdsMatch,
} from './telegram-chat-id.util';
import {
  buildTelegramGroupExportMatch,
  expandTelegramGroupIds,
  signalDateRangeFilter,
} from './telegram-signal-query.util';
import { BrokerAccountService } from '../brokers/broker-account.service';
import { hydrateTelegramSignalPayload } from './telegram-signal-db.util';

export type TelegramSignalBrokerTicketState = 'pending' | 'position' | 'missing';

@Injectable()
export class TelegramGroupSignalsService {
  constructor(
    private readonly auth: TelegramAuthService,
    private readonly brokers: BrokerAccountService,
    private readonly discovery: TelegramGroupDiscoveryService,
    private readonly history: TelegramHistoryImportService,
    private readonly listener: TelegramGroupListenerService,
    private readonly messageForward: TelegramGroupMessageForwardService,
    @InjectModel(TelegramUserLink.name)
    private readonly links: Model<TelegramUserLink>,
    @InjectModel(TelegramMonitoredGroup.name)
    private readonly groups: Model<TelegramMonitoredGroup>,
    @InjectModel(TelegramIngestedSignal.name)
    private readonly signals: Model<TelegramIngestedSignal>,
  ) {}

  async connectionStatus(ownerId: string) {
    const link = await this.links.findOne({ ownerId: new Types.ObjectId(ownerId) }).exec();
    const tradeTargets = link ? resolveTelegramAutoTradeTargets(link) : [];
    const monitored = await this.groups.countDocuments({ ownerId: new Types.ObjectId(ownerId), enabled: true });
    return {
      status: link?.status ?? 'disconnected',
      phoneNumberMasked: link?.phoneNumberMasked,
      notifyLiveSignals: link?.notifyLiveSignals ?? false,
      forwardMessagesEnabled: link?.forwardMessagesEnabled ?? false,
      forwardMessagesToChatId: link?.forwardMessagesToChatId?.trim() || undefined,
      forwardMessagesToTitle: link?.forwardMessagesToTitle?.trim() || undefined,
      autoTradeEnabled: link?.autoTradeEnabled ?? false,
      smartOrderEnabled: link?.smartOrderEnabled ?? false,
      smartOrders: (link?.smartOrders ?? []).map((order) => ({
        accountId: String(order.accountId),
        volume: order.volume,
        stopLossPoints: order.stopLossPoints,
        takeProfitPoints: order.takeProfitPoints,
      })),
      autoTradeAccountId: link?.autoTradeAccountId ? String(link.autoTradeAccountId) : undefined,
      autoTradeVolume: link?.autoTradeVolume ?? 0.01,
      autoTradeAccounts: tradeTargets.map((row) => {
        const stored = link?.autoTradeAccounts?.find((entry) => String(entry.accountId) === row.accountId);
        const smart = stored?.smartOrder;
        return {
          accountId: row.accountId,
          volume: row.volume,
          profitProtect: row.profitProtect,
          ...(smart
            ? {
                smartOrder: {
                  enabled: Boolean(smart.enabled),
                  volume: smart.volume,
                  stopLossPoints: smart.stopLossPoints,
                  takeProfitPoints: smart.takeProfitPoints,
                },
              }
            : {}),
        };
      }),
      autoTradeEntryTolerancePoints: link?.autoTradeEntryTolerancePoints ?? 3,
      autoTradeTrailSlEnabled: link?.autoTradeTrailSlEnabled ?? false,
      autoTradeTrailStartPoints: link?.autoTradeTrailStartPoints ?? 20,
      autoTradeTrailSlUpsidePoints: link?.autoTradeTrailSlUpsidePoints ?? 5,
      autoTradeTrailSlDownsidePoints: link?.autoTradeTrailSlDownsidePoints ?? 5,
      autoTradeOmitTakeProfit: link?.autoTradeOmitTakeProfit ?? true,
      enabledGroups: monitored,
      lastError: link?.lastError,
      connectedAt: link?.connectedAt,
    };
  }

  startConnect(ownerId: string, phoneNumber: string) {
    return this.auth.startConnect(ownerId, phoneNumber);
  }

  verifyCode(ownerId: string, code: string) {
    return this.auth.verifyCode(ownerId, code);
  }

  async verifyCodeAndListen(ownerId: string, code: string) {
    const result = await this.auth.verifyCode(ownerId, code);
    if (result.status === 'connected') {
      await this.listener.refreshOwner(ownerId);
    }
    return result;
  }

  async verifyPassword(ownerId: string, password: string) {
    const result = await this.auth.verifyPassword(ownerId, password);
    await this.listener.refreshOwner(ownerId);
    return result;
  }

  async disconnect(ownerId: string) {
    return this.auth.disconnect(ownerId);
  }

  /** Fetch chats from Telegram and upsert into DB (keeps existing enabled flags). */
  async syncDiscoveredGroups(ownerId: string) {
    const discovered = await this.discovery.listGroups(ownerId);
    if (discovered.length === 0) {
      throw new ServiceUnavailableException(
        'No Telegram groups or channels were found. Saved groups were not changed; check the connected account and retry.',
      );
    }
    const ownerOid = new Types.ObjectId(ownerId);
    for (const row of discovered) {
      const chatId = canonicalTelegramStorageChatId(row.chatId);
      const aliasKeys = telegramChatIdAliases(row.chatId);
      const existing = await this.groups
        .findOne({ ownerId: ownerOid, chatId: { $in: aliasKeys } })
        .exec();
      await this.groups
        .findOneAndUpdate(
          { ownerId: ownerOid, chatId },
          {
            ownerId: ownerOid,
            chatId,
            title: row.title,
            enabled: existing?.enabled ?? false,
            isOwnGroup: row.isOwnGroup,
          },
          { upsert: true },
        )
        .exec();
      await this.groups
        .deleteMany({
          ownerId: ownerOid,
          chatId: { $in: aliasKeys.filter((id) => id !== chatId) },
        })
        .exec();
    }
    await this.groups
      .deleteMany({
        ownerId: ownerOid,
        chatId: { $nin: discovered.map((row) => canonicalTelegramStorageChatId(row.chatId)) },
      })
      .exec();
    await this.listener.refreshOwner(ownerId);
    const groups = await this.listMonitoredGroups(ownerId);
    return {
      discovered: groups.length,
      groups,
    };
  }

  async listMonitoredGroups(ownerId: string) {
    const rows = await this.groups
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .sort({ title: 1 })
      .lean()
      .exec();
    return dedupeTelegramGroupListRows(
      rows.map((row) => ({
        chatId: String(row.chatId),
        title: String(row.title || row.chatId),
        enabled: Boolean(row.enabled),
        isOwnGroup: Boolean(row.isOwnGroup),
        historyImportLimit: row.historyImportLimit,
      })),
    );
  }

  async listForwardDestinationGroups(ownerId: string) {
    const rows = await this.listMonitoredGroups(ownerId);
    return rows.filter((row) => row.isOwnGroup);
  }

  async upsertMonitoredGroups(ownerId: string, rows: Array<{ chatId: string; title: string; enabled?: boolean }>) {
    const ownerOid = new Types.ObjectId(ownerId);
    for (const row of rows) {
      await this.groups.findOneAndUpdate(
        { ownerId: ownerOid, chatId: row.chatId },
        {
          ownerId: ownerOid,
          chatId: row.chatId,
          title: row.title,
          ...(typeof row.enabled === 'boolean' ? { enabled: row.enabled } : {}),
        },
        { upsert: true },
      ).exec();
    }
    await this.listener.refreshOwner(ownerId);
    return this.listMonitoredGroups(ownerId);
  }

  async setGroupEnabled(ownerId: string, chatId: string, enabled: boolean) {
    const ownerOid = new Types.ObjectId(ownerId);
    const aliases = telegramChatIdAliases(chatId.trim());
    const row = await this.groups.findOneAndUpdate(
      { ownerId: ownerOid, chatId: { $in: aliases } },
      { enabled },
      { returnDocument: 'after' },
    ).exec();
    if (!row) throw new NotFoundException('Group not found. Sync groups from Telegram first.');
    await this.listener.refreshOwner(ownerId);
    return row;
  }

  async setTrailSlToggle(ownerId: string, enabled: boolean) {
    await this.links.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId) },
      {
        autoTradeTrailSlEnabled: enabled,
        ...(enabled ? { autoTradeOmitTakeProfit: true } : {}),
      },
      { upsert: true },
    ).exec();
    return this.connectionStatus(ownerId);
  }

  async setNotifyLive(ownerId: string, enabled: boolean) {
    await this.links.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId) },
      { notifyLiveSignals: enabled },
      { upsert: true },
    ).exec();
    return { notifyLiveSignals: enabled };
  }

  async setMessageForward(ownerId: string, body: TelegramMessageForwardDto) {
    let dest = body.destinationChatId?.trim() ?? '';
    let destTitle = body.destinationTitle?.trim() ?? '';
    if (dest && !/^-?\d+$/.test(dest)) {
      try {
        const resolved = await this.discovery.resolveChatId(ownerId, dest);
        dest = resolved.chatId;
        destTitle = resolved.title;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new BadRequestException(msg || 'Could not resolve destination chat.');
      }
    }
    if (body.enabled && !dest) {
      throw new BadRequestException('Pick a destination chat when message forward is enabled.');
    }
    if (body.enabled) this.messageForward.assertBotConfigured();
    const patch: Record<string, unknown> = { forwardMessagesEnabled: body.enabled };
    if (dest || body.destinationTitle !== undefined) {
      patch.forwardMessagesToChatId = dest;
      patch.forwardMessagesToTitle = destTitle || body.destinationTitle?.trim() || '';
    }
    await this.links
      .findOneAndUpdate({ ownerId: new Types.ObjectId(ownerId) }, patch, { upsert: true })
      .exec();
    this.messageForward.invalidateOwner(ownerId);
    return this.connectionStatus(ownerId);
  }

  async setAutoTrade(
    ownerId: string,
    input: {
      enabled: boolean;
      accountId?: string;
      volume?: number;
      accountVolumes?: import('./telegram-auto-trade-targets.util').AutoTradeAccountVolumeInput[];
      entryTolerancePoints?: number;
      trailSlEnabled?: boolean;
      trailStartPoints?: number;
      trailSlUpsidePoints?: number;
      trailSlDownsidePoints?: number;
      omitTakeProfit?: boolean;
      smartOrderEnabled?: boolean;
    },
  ) {
    const patch: Record<string, unknown> = { autoTradeEnabled: input.enabled };
    if (input.smartOrderEnabled !== undefined) {
      patch.smartOrderEnabled = input.smartOrderEnabled;
    }

    if (input.enabled) {
      const incoming =
        input.accountVolumes !== undefined
          ? normalizeAutoTradeAccountRows(input.accountVolumes)
          : input.accountId
            ? normalizeAutoTradeAccountRows([
                { accountId: input.accountId, volume: input.volume ?? 0.01 },
              ])
            : [];
      if (incoming.length === 0) {
        const existing = await this.links.findOne({ ownerId: new Types.ObjectId(ownerId) }).exec();
        const kept = existing ? resolveTelegramAutoTradeTargets(existing) : [];
        if (kept.length === 0) {
          throw new BadRequestException('Select at least one MT5 account with volume for auto-trade.');
        }
      }
    }

    if (input.accountVolumes !== undefined) {
      const saved = await this.links
        .findOne({ ownerId: new Types.ObjectId(ownerId) })
        .select('autoTradeAccounts')
        .lean()
        .exec();
      const rows = normalizeAutoTradeAccountRows(input.accountVolumes, saved?.autoTradeAccounts);
      patch.autoTradeAccounts = rows;
      patch.smartOrders = syncLegacySmartOrdersFromAccountRows(rows);
      if (rows[0]) {
        patch.autoTradeAccountId = rows[0].accountId;
        patch.autoTradeVolume = rows[0].volume;
      }
    } else {
      if (input.accountId !== undefined) {
        patch.autoTradeAccountId = input.accountId
          ? new Types.ObjectId(input.accountId)
          : undefined;
      }
      if (input.volume !== undefined) {
        patch.autoTradeVolume = input.volume;
      }
      if (input.accountId && input.volume !== undefined) {
        patch.autoTradeAccounts = [
          {
            accountId: new Types.ObjectId(input.accountId),
            volume: input.volume,
          },
        ];
      }
    }

    if (input.entryTolerancePoints !== undefined) {
      patch.autoTradeEntryTolerancePoints = input.entryTolerancePoints;
    }
    if (input.trailSlEnabled !== undefined) {
      patch.autoTradeTrailSlEnabled = input.trailSlEnabled;
    }
    if (input.trailStartPoints !== undefined) {
      patch.autoTradeTrailStartPoints = input.trailStartPoints;
    }
    if (input.trailSlUpsidePoints !== undefined) {
      patch.autoTradeTrailSlUpsidePoints = input.trailSlUpsidePoints;
    }
    if (input.trailSlDownsidePoints !== undefined) {
      patch.autoTradeTrailSlDownsidePoints = input.trailSlDownsidePoints;
    }
    if (input.omitTakeProfit !== undefined) {
      patch.autoTradeOmitTakeProfit = input.omitTakeProfit;
    }
    await this.links.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId) },
      patch,
      { upsert: true },
    ).exec();
    const link = await this.links.findOne({ ownerId: new Types.ObjectId(ownerId) }).lean().exec();
    const targets = link ? resolveTelegramAutoTradeTargets(link as TelegramUserLink) : [];
    return {
      autoTradeEnabled: input.enabled,
      autoTradeAccountId: targets[0]?.accountId,
      autoTradeVolume: targets[0]?.volume,
      autoTradeAccounts: targets.map((row) => ({
        accountId: row.accountId,
        volume: row.volume,
        profitProtect: row.profitProtect,
      })),
      autoTradeTrailSlEnabled: Boolean(link?.autoTradeTrailSlEnabled),
      autoTradeTrailStartPoints: link?.autoTradeTrailStartPoints ?? 20,
      autoTradeTrailSlUpsidePoints: link?.autoTradeTrailSlUpsidePoints ?? 5,
      autoTradeTrailSlDownsidePoints: link?.autoTradeTrailSlDownsidePoints ?? 5,
      autoTradeOmitTakeProfit: link?.autoTradeOmitTakeProfit ?? true,
    };
  }

  async setSmartOrder(
    ownerId: string,
    input: import('./dto/telegram-group-signals.dto').TelegramSmartOrderSettingsDto,
  ) {
    if (input.enabled && !input.orders.length) {
      throw new BadRequestException('Configure at least one smart order.');
    }
    const current = await this.links.findOne({ ownerId: new Types.ObjectId(ownerId) }).exec();
    if (!current) throw new BadRequestException('Connect Telegram before configuring smart orders.');
    const selected = new Set(resolveTelegramAutoTradeTargets(current).map((row) => row.accountId));
    if (input.enabled && input.orders.some((row) => !selected.has(row.accountId))) {
      throw new BadRequestException('Select each smart order account in MT5 auto-trade first.');
    }
    const orders = input.orders.map((order) => ({
      ...order,
      accountId: new Types.ObjectId(order.accountId),
    }));
    let accountRows = [...(current.autoTradeAccounts ?? [])];
    if (accountRows.length === 0 && current.autoTradeAccountId) {
      accountRows = [
        {
          accountId: current.autoTradeAccountId,
          volume: current.autoTradeVolume ?? 0.01,
        } as (typeof accountRows)[0],
      ];
    }
    const mergedAccounts = accountRows.map((row) => {
      const id = String(row.accountId);
      const order = orders.find((entry) => String(entry.accountId) === id);
      if (order) {
        return {
          accountId: row.accountId,
          volume: order.volume,
          profitProtect: row.profitProtect,
          smartOrder: {
            enabled: true,
            volume: order.volume,
            stopLossPoints: order.stopLossPoints,
            takeProfitPoints: order.takeProfitPoints,
          },
        };
      }
      return {
        accountId: row.accountId,
        volume: row.volume,
        profitProtect: row.profitProtect,
        smartOrder: row.smartOrder,
      };
    });
    const result = await this.links.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId) },
      {
        smartOrderEnabled: input.enabled,
        smartOrders: orders,
        ...(mergedAccounts.length > 0 ? { autoTradeAccounts: mergedAccounts } : {}),
      },
      { upsert: false, runValidators: true },
    ).exec();
    if (!result) throw new BadRequestException('Connect Telegram before configuring smart orders.');
    return this.connectionStatus(ownerId);
  }

  importHistory(ownerId: string, chatId: string, limit?: number) {
    return this.history.importHistory(ownerId, chatId, limit);
  }

  async exportSignalsXlsx(
    ownerId: string,
    body: TelegramSignalsExportDto,
  ): Promise<{ buffer: Buffer; rowCount: number }> {
    const chatIds = [...new Set(body.chatIds.map((c) => c.trim()).filter(Boolean))];
    if (chatIds.length === 0) {
      throw new BadRequestException('Select at least one group.');
    }
    if (body.range === 'custom' && (!body.fromDate?.trim() || !body.toDate?.trim())) {
      throw new BadRequestException('Custom range requires fromDate and toDate (YYYY-MM-DD, IST).');
    }
    let from: Date;
    let toExclusive: Date;
    try {
      ({ from, toExclusive } = resolveTelegramExportDateRange({
        range: body.range,
        fromDate: body.fromDate,
        toDate: body.toDate,
      }));
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Invalid export date range.');
    }
    const ownerOid = new Types.ObjectId(ownerId);
    const monitored = await this.groups.find({ ownerId: ownerOid }).lean().exec();
    const resolveTitle = (chatId: string): string => {
      const hit = monitored.find((row) => telegramChatIdsMatch(row.chatId, chatId));
      return hit?.title ?? chatId;
    };
    const groups = chatIds.map((chatId) => ({
      chatId,
      title: resolveTitle(chatId),
    }));
    const groupTitles = groups.map((g) => g.title);
    const BATCH = 500;
    const MAX = 15_000;

    const fetchRows = async (
      extraFilter?: Record<string, unknown>,
    ): Promise<Array<TelegramIngestedSignal & { createdAt?: Date }>> => {
      const andClause: Record<string, unknown>[] = [buildTelegramGroupExportMatch(chatIds, groupTitles)];
      if (extraFilter) andClause.push(extraFilter);
      const filter = {
        ownerId: ownerOid,
        $and: andClause,
      };
      const out: Array<TelegramIngestedSignal & { createdAt?: Date }> = [];
      let skip = 0;
      while (true) {
        const batch = await this.signals
          .find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(BATCH)
          .lean()
          .exec();
        if (!batch.length) break;
        for (const row of batch) {
          out.push(row as TelegramIngestedSignal & { createdAt?: Date });
        }
        if (out.length > MAX) {
          throw new BadRequestException(
            `Too many signals (${out.length}). Narrow the date range or export fewer groups (max ${MAX}).`,
          );
        }
        if (batch.length < BATCH) break;
        skip += BATCH;
      }
      return out;
    };

    let allRows = await fetchRows(signalDateRangeFilter(from, toExclusive));
    if (allRows.length === 0) {
      const wide = resolveTelegramExportDateRange({ range: 'last_3_months' });
      allRows = await fetchRows(signalDateRangeFilter(wide.from, wide.toExclusive));
    }
    if (allRows.length === 0) {
      allRows = await fetchRows();
    }

    const buffer = await buildTelegramSignalsXlsx({ groups, rows: allRows });
    return { buffer, rowCount: allRows.length };
  }

  async listSignals(ownerId: string, limit = 50, todayOnly = false, listeningOnly = false) {
    const ownerOid = new Types.ObjectId(ownerId);
    const filter: Record<string, unknown> = {
      ownerId: ownerOid,
    };
    if (todayOnly) {
      const dayStart = istPeriodStart('day');
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
      Object.assign(filter, signalDateRangeFilter(dayStart, dayEnd));
    }
    if (listeningOnly) {
      const enabled = await this.groups.find({ ownerId: ownerOid, enabled: true }).lean().exec();
      const chatIds = enabled.map((g) => g.chatId);
      const titles = enabled.map((g) => g.title);
      if (chatIds.length === 0) return [];
      Object.assign(filter, buildTelegramGroupExportMatch(chatIds, titles));
    }
    const rows = await this.signals
      .find(filter)
      .sort({ 'payload.source.messageTimestamp': -1, createdAt: -1 })
      .limit(Math.min(200, Math.max(1, limit)))
      .exec();
    const mapped = rows.map((row) => {
      const stamped = row as typeof row & { createdAt?: Date };
      const primaryExec = row.tradeExecutions?.find((ex) => ex.tradeTicket > 0);
      const tradeAccountId = row.tradeAccountId
        ? String(row.tradeAccountId)
        : primaryExec
          ? String(primaryExec.accountId)
          : undefined;
      return {
        id: String(row._id),
        status: row.status,
        ingestKind: row.ingestKind,
        rejectReason: row.rejectReason,
        tradeTicket: row.tradeTicket,
        tradePending: row.tradePending ?? false,
        tradeAccountId,
        tradeExecutions: (row.tradeExecutions ?? []).map((ex) => ({
          accountId: String(ex.accountId),
          tradeTicket: ex.tradeTicket,
          tradePending: ex.tradePending ?? false,
        })),
        tradeExecutionError: row.tradeExecutionError,
        rawMessage: row.rawMessage,
        signal: hydrateTelegramSignalPayload(row.payload, row.rawMessage),
        createdAt: stamped.createdAt,
      };
    });
    try {
      return await this.attachBrokerTicketState(ownerId, mapped);
    } catch {
      return mapped;
    }
  }

  private async attachBrokerTicketState(
    ownerId: string,
    rows: Array<{
      tradeTicket?: number;
      tradePending?: boolean;
      tradeAccountId?: string;
      tradeExecutions?: Array<{ accountId: string; tradeTicket: number; tradePending?: boolean }>;
      [key: string]: unknown;
    }>,
  ) {
    const withTicket = rows.filter((row) => {
      const ticket =
        row.tradeTicket ?? row.tradeExecutions?.find((ex) => ex.tradeTicket > 0)?.tradeTicket;
      return (ticket ?? 0) > 0;
    });
    if (withTicket.length === 0) return rows;

    const accountIds = new Set<string>();
    for (const row of withTicket) {
      if (row.tradeAccountId) accountIds.add(row.tradeAccountId);
      for (const ex of row.tradeExecutions ?? []) {
        if (ex.tradeTicket > 0) accountIds.add(ex.accountId);
      }
    }

    const pendingByAccount = new Map<string, Set<number>>();
    const positionByAccount = new Map<string, Set<number>>();
    const accountLabels = new Map<string, string>();
    const queriedAccounts = new Set<string>();

    for (const accountId of accountIds) {
      try {
        const pending = await this.brokers.listPendingOrders(ownerId, accountId);
        const pendingSet = new Set<number>();
        for (const order of pending.orders) pendingSet.add(order.ticket);
        pendingByAccount.set(accountId, pendingSet);
        const open = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
        const positionSet = new Set<number>();
        for (const pos of open.positions) positionSet.add(pos.ticket);
        positionByAccount.set(accountId, positionSet);
        accountLabels.set(accountId, await this.brokers.resolveAccountLabel(ownerId, accountId));
        queriedAccounts.add(accountId);
      } catch {
        /* broker offline — omit live state */
      }
    }

    return rows.map((row) => {
      const ticket =
        row.tradeTicket ?? row.tradeExecutions?.find((ex) => ex.tradeTicket > 0)?.tradeTicket;
      const accountId =
        row.tradeAccountId
        ?? (ticket
          ? row.tradeExecutions?.find((ex) => ex.tradeTicket === ticket)?.accountId
          : undefined);
      let brokerTicketState: TelegramSignalBrokerTicketState | undefined;
      if (ticket && ticket > 0 && accountId && queriedAccounts.has(accountId)) {
        const pendingTickets = pendingByAccount.get(accountId) ?? new Set();
        const positionTickets = positionByAccount.get(accountId) ?? new Set();
        if (pendingTickets.has(ticket)) brokerTicketState = 'pending';
        else if (positionTickets.has(ticket)) brokerTicketState = 'position';
        else brokerTicketState = 'missing';
      }
      const tradeAccountLabel = row.tradeAccountId
        ? accountLabels.get(row.tradeAccountId)
        : undefined;
      return {
        ...row,
        brokerTicketState,
        tradeAccountLabel,
      };
    });
  }

  /** Integration hook for other services (execution / auto-trade) — read-only queue. */
  async listReceivedSignals(ownerId: string, limit = 20) {
    const rows = await this.signals
      .find({ ownerId: new Types.ObjectId(ownerId), status: { $in: ['RECEIVED', 'NOTIFIED'] } })
      .sort({ createdAt: -1 })
      .limit(limit)
      .exec();
    return rows.map((row) => row.payload);
  }
}