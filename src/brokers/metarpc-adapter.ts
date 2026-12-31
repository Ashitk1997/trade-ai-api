import { BrokerPlatform } from './broker-account.schema';
import {
  MetaRpcConnectionResult,
  MetaRpcConnectInput,
  MetaRpcHealth,
  MetaRpcOrderSendInput,
  MetaRpcOrderSendResult,
  MetaRpcOpenedOrder,
  MetaRpcPriceBar,
  MetaRpcSymbolTick,
  MetaRpcAccountSummary,
  MetaRpcSymbolSpec,
  MetaRpcPositionInfo,
  MetaRpcOrderCloseResult,
  MetaRpcOrderModifyResult,
} from './metarpc.types';
import { MetaRpcHttpClient } from './metarpc-http.client';
import { buildFallbackSymbolSpec, parseSymbolSpecification } from './symbol-spec';
import { isMetaRpcTickUnavailableError, symbolTickCandidates } from './metarpc-tick.util';
import { executionSideFromType, formatMt5OrderTypeLabel, isPendingMt5Type } from './mt5-order-kind.util';

/** One PriceHistory call stays small enough for MetaRPC to return JSON. */
const PRICE_HISTORY_PAGE = 400;

/** MetaRPC may return unix seconds or milliseconds; charts need seconds. */
export function normalizeUnixSeconds(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value > 1e11 ? Math.floor(value / 1000) : Math.floor(value);
}

export interface MetaRpcAdapter {
  connect(input: MetaRpcConnectInput): Promise<MetaRpcConnectionResult>;
  checkConnect(terminalId: string): Promise<MetaRpcHealth>;
  disconnect(terminalId: string): Promise<void>;
  orderSend(terminalId: string, input: MetaRpcOrderSendInput): Promise<MetaRpcOrderSendResult>;
  symbolInfoTick(terminalId: string, symbol: string): Promise<MetaRpcSymbolTick>;
  openedOrders(terminalId: string): Promise<MetaRpcOpenedOrder[]>;
  listPositions(terminalId: string): Promise<MetaRpcPositionInfo[]>;
  listPendingOrders(terminalId: string): Promise<MetaRpcPositionInfo[]>;
  orderClose(terminalId: string, input: { ticket: number; volume?: number; slippage?: number }): Promise<MetaRpcOrderCloseResult>;
  orderModify(
    terminalId: string,
    input: { ticket: number; price?: number; stopLoss?: number; takeProfit?: number },
  ): Promise<MetaRpcOrderModifyResult>;
  priceHistory(
    terminalId: string,
    input: { symbol: string; timeframe: number; maxBars: number; fromTime?: number; toTime?: number },
  ): Promise<MetaRpcPriceBar[]>;
  tradeHistory(terminalId: string, input?: { pageSize?: number }): Promise<MetaRpcPositionInfo[]>;
  tradeHistoryPages(terminalId: string, input?: { since?: number }): Promise<{ rows: MetaRpcPositionInfo[]; complete: boolean }>;
  accountSummary(terminalId: string): Promise<MetaRpcAccountSummary>;
  symbolSpecification(terminalId: string, symbol: string): Promise<MetaRpcSymbolSpec>;
}

const HISTORY_PAGE = 200;
const HISTORY_MAX_PAGES = 25;
/** No new page is asked after this long, so the page of the user does not time out. */
const HISTORY_BUDGET_MS = 40_000;
/** A page is by open time, so a trade held for days can close after newer ones. */
const HISTORY_HELD_S = 7 * 86_400;

abstract class BaseMetaRpcAdapter implements MetaRpcAdapter {
  protected abstract readonly platform: BrokerPlatform;

  constructor(protected readonly http: MetaRpcHttpClient) {}

  async connect(input: MetaRpcConnectInput): Promise<MetaRpcConnectionResult> {
    const path = input.connectionMode === 'CLUSTER' ? '/ConnectEx' : '/Connect';
    const query = input.connectionMode === 'CLUSTER'
      ? {
          user: input.accountLogin,
          password: input.password,
          mtClusterName: input.serverName,
          timeoutSeconds: 120,
        }
      : {
          user: input.accountLogin,
          password: input.password,
          host: input.serverName,
          port: input.port,
          timeoutSeconds: 120,
        };
    const result = await this.http.get<{
      terminalInstanceGuid?: string;
      uniqueIdentifier?: string;
      terminalType?: string;
    }>(this.platform, path, input.terminalId, query);
    const terminalId = result.terminalInstanceGuid ?? result.uniqueIdentifier;

    if (!terminalId || (input.terminalId && terminalId !== input.terminalId)) {
      throw new Error('MetaRPC returned an unexpected terminal identifier.');
    }
    return { terminalId, terminalType: result.terminalType };
  }

  async checkConnect(terminalId: string): Promise<MetaRpcHealth> {
    const result = await this.http.get<{
      healthCheck?: {
        isAlive?: boolean;
        apiIsAlive?: boolean;
        terminalIsConnectedToMtServer?: boolean;
        ErrorMessage?: string;
      };
    }>(this.platform, '/CheckConnect', terminalId);
    const health = result.healthCheck;
    if (!health) throw new Error('MetaRPC omitted connection health data.');
    return {
      isAlive: health.isAlive === true,
      apiIsAlive: health.apiIsAlive === true,
      terminalIsConnectedToMtServer: health.terminalIsConnectedToMtServer === true,
      errorMessage: health.ErrorMessage,
    };
  }

  async disconnect(terminalId: string): Promise<void> {
    await this.http.get(this.platform, '/Disconnect', terminalId);
  }

  async orderSend(terminalId: string, input: MetaRpcOrderSendInput): Promise<MetaRpcOrderSendResult> {
    if (this.platform === 'MT4') {
      throw new Error('Market orders through MetaRPC are supported for MT5 accounts only.');
    }
    const query: Record<string, string | number | undefined> = {
      symbol: input.symbol,
      operation: input.operation,
      volume: input.volume,
      comment: input.comment ?? 'TradeAIPro',
    };
    if (input.price !== undefined) query.price = input.price;
    if (input.stopLimitPrice !== undefined) query.stopLimitPrice = input.stopLimitPrice;
    if (input.stopLoss !== undefined) query.stopLoss = input.stopLoss;
    if (input.takeProfit !== undefined) query.takeProfit = input.takeProfit;

    const result = await this.http.get<{
      returnedCode?: number;
      returnedStringCode?: string;
      order?: number;
      deal?: number;
      volume?: number;
      price?: number;
    }>(this.platform, '/OrderSend', terminalId, query);

    if (result.returnedCode === undefined) {
      throw new Error('MetaRPC omitted the order execution result.');
    }
    return {
      returnedCode: result.returnedCode,
      returnedStringCode: result.returnedStringCode,
      order: result.order,
      deal: result.deal,
      volume: result.volume,
      price: result.price,
    };
  }

  async symbolInfoTick(terminalId: string, symbol: string): Promise<MetaRpcSymbolTick> {
    if (this.platform === 'MT4') {
      throw new Error('Symbol ticks through MetaRPC are supported for MT5 accounts only.');
    }
    let lastError: unknown;
    for (const candidate of symbolTickCandidates(symbol)) {
      try {
        return await this.fetchSymbolInfoTickPage(terminalId, candidate);
      } catch (error) {
        lastError = error;
        if (!isMetaRpcTickUnavailableError(error)) throw error;
      }
    }
    for (const candidate of symbolTickCandidates(symbol)) {
      try {
        const bars = await this.fetchPriceHistoryPage(terminalId, {
          symbol: candidate,
          timeframe: 1,
          maxBars: 3,
        });
        const last = bars.at(-1);
        if (last && last.close > 0) {
          const spread = Math.max(0.1, (last.high - last.low) * 0.15);
          const half = spread / 2;
          return {
            bid: last.close - half,
            ask: last.close + half,
            time: last.time,
          };
        }
      } catch {
        /* try next symbol name */
      }
    }
    throw lastError instanceof Error ? lastError : new Error('MetaRPC symbol tick is unavailable.');
  }

  private async fetchSymbolInfoTickPage(terminalId: string, symbol: string): Promise<MetaRpcSymbolTick> {
    const result = await this.http.get<{ bid?: number; ask?: number; time?: number }>(
      this.platform,
      '/SymbolInfoTick',
      terminalId,
      { symbol },
    );
    if (result.bid === undefined || result.ask === undefined) {
      throw new Error('MetaRPC omitted symbol tick data.');
    }
    return {
      bid: result.bid,
      ask: result.ask,
      time: result.time !== undefined ? normalizeUnixSeconds(result.time) : undefined,
    };
  }

  async openedOrders(terminalId: string): Promise<MetaRpcOpenedOrder[]> {
    const positions = await this.listPositions(terminalId);
    return positions.map((row) => ({ symbol: row.symbol }));
  }

  async listPositions(terminalId: string): Promise<MetaRpcPositionInfo[]> {
    if (this.platform === 'MT4') {
      throw new Error('Opened positions through MetaRPC are supported for MT5 accounts only.');
    }
    const rows = await this.fetchOpenedOrders(terminalId);
    return rows.filter((row) => !row.pending);
  }

  async listPendingOrders(terminalId: string): Promise<MetaRpcPositionInfo[]> {
    if (this.platform === 'MT4') {
      throw new Error('Pending orders through MetaRPC are supported for MT5 accounts only.');
    }
    const rows = await this.fetchOpenedOrders(terminalId);
    return rows.filter((row) => row.pending === true);
  }

  private async fetchOpenedOrders(terminalId: string): Promise<MetaRpcPositionInfo[]> {
    const result = await this.http.get<unknown>(this.platform, '/OpenedOrders', terminalId);
    const rows = collectOpenedOrderRows(result);
    return rows.map(mapOpenedOrderRow).filter((row) => row.ticket > 0 && row.symbol.length > 0 && row.volume > 0);
  }

  async tradeHistory(terminalId: string, input?: { pageSize?: number }): Promise<MetaRpcPositionInfo[]> {
    const pageSize = Math.min(200, Math.max(1, Math.floor(input?.pageSize ?? 50)));
    const result = await this.http.get<unknown>(this.platform, '/PositionsHistory', terminalId, { pageSize });
    return mapPositionRows(result);
  }

  /**
   * The closed trades page by page, back to `since` (seconds). `complete` is false when older trades can be missing.
   * The vendor does not say if pages count from 0 or 1, so a repeated page 1 is passed over and repeated rows are dropped.
   */
  async tradeHistoryPages(terminalId: string, input?: { since?: number }): Promise<{ rows: MetaRpcPositionInfo[]; complete: boolean }> {
    const until = Date.now() + HISTORY_BUDGET_MS;
    let page = await this.tradeHistory(terminalId, { pageSize: HISTORY_PAGE });
    const rows = new Map<string, MetaRpcPositionInfo>();
    const add = () => {
      const before = rows.size;
      for (const row of page) rows.set([row.ticket, row.closedAt, row.volume, row.profit].join(':'), row);
      return rows.size > before;
    };
    add();
    const done = (complete: boolean) => ({ rows: [...rows.values()], complete });
    // More than was asked for: the page size was not used, so this is everything.
    if (page.length !== HISTORY_PAGE) return done(true);
    const reached = () => {
      const [first, last] = [page[0].closedAt, page[page.length - 1].closedAt];
      return input?.since !== undefined && first !== undefined && last !== undefined && first > last
        && page.every((row) => row.closedAt !== undefined && row.closedAt < input.since! - HISTORY_HELD_S);
    };
    for (let pageNumber = 1; pageNumber <= HISTORY_MAX_PAGES && Date.now() < until; pageNumber += 1) {
      if (reached()) return done(true);
      try {
        page = mapPositionRows(await this.http.get<unknown>(this.platform, '/PositionsHistory', terminalId, {
          pageSize: HISTORY_PAGE, itemsPerPage: HISTORY_PAGE, pageNumber,
        }));
      } catch {
        return done(false);
      }
      const isNew = add();
      if (page.length < HISTORY_PAGE) return done(true);
      if (!isNew && pageNumber > 1) return done(false);
    }
    return done(false);
  }

  async orderClose(
    terminalId: string,
    input: { ticket: number; volume?: number; slippage?: number },
  ): Promise<MetaRpcOrderCloseResult> {
    if (this.platform === 'MT4') {
      throw new Error('Closing orders through MetaRPC is supported for MT5 accounts only.');
    }
    const result = await this.http.get<{ returnedCode?: number; returnedStringCode?: string }>(
      this.platform,
      '/OrderClose',
      terminalId,
      {
        ticket: input.ticket,
        volume: input.volume ?? 0,
        slippage: input.slippage ?? 30,
      },
    );
    if (result.returnedCode === undefined) {
      throw new Error('MetaRPC omitted the order close result.');
    }
    return {
      returnedCode: result.returnedCode,
      returnedStringCode: result.returnedStringCode,
    };
  }

  async orderModify(
    terminalId: string,
    input: { ticket: number; price?: number; stopLoss?: number; takeProfit?: number },
  ): Promise<MetaRpcOrderModifyResult> {
    if (this.platform === 'MT4') {
      throw new Error('Modifying orders through MetaRPC is supported for MT5 accounts only.');
    }
    const query: Record<string, string | number | undefined> = { ticket: input.ticket };
    if (input.price !== undefined) query.price = input.price;
    if (input.stopLoss !== undefined) query.stopLoss = input.stopLoss;
    if (input.takeProfit !== undefined) query.takeProfit = input.takeProfit;
    const result = await this.http.get<{ returnedCode?: number; returnedStringCode?: string }>(
      this.platform,
      '/OrderModify',
      terminalId,
      query,
    );
    if (result.returnedCode === undefined) {
      throw new Error('MetaRPC omitted the order modify result.');
    }
    return {
      returnedCode: result.returnedCode,
      returnedStringCode: result.returnedStringCode,
    };
  }

  async priceHistory(
    terminalId: string,
    input: { symbol: string; timeframe: number; maxBars: number; fromTime?: number; toTime?: number; pageSize?: number },
  ): Promise<MetaRpcPriceBar[]> {
    if (this.platform === 'MT4') {
      throw new Error('Price history through MetaRPC is supported for MT5 accounts only.');
    }
    const maxBars = Math.min(20_000, Math.max(1, Math.floor(input.maxBars) || 1));
    // Backtests read long histories in larger pages; live reads stay small.
    const pageSize = Math.min(5_000, Math.max(PRICE_HISTORY_PAGE, input.pageSize ?? 0));
    if (maxBars <= pageSize) {
      return this.fetchPriceHistoryPage(terminalId, { ...input, maxBars });
    }

    const collected: MetaRpcPriceBar[] = [];
    const fromTime = input.fromTime && input.fromTime > 0 ? input.fromTime : 0;
    let toTime = input.toTime && input.toTime > 0 ? input.toTime : 0;
    for (let page = 0; page < 60 && collected.length < maxBars; page += 1) {
      let pageBars: MetaRpcPriceBar[];
      try {
        pageBars = await this.fetchPriceHistoryPage(terminalId, {
          symbol: input.symbol,
          timeframe: input.timeframe,
          maxBars: Math.min(pageSize, maxBars - collected.length),
          fromTime,
          toTime,
        });
      } catch (error) {
        if (collected.length > 0) break;
        throw error;
      }
      if (!pageBars.length) break;
      const before = collected.length;
      const byTime = new Map<number, MetaRpcPriceBar>();
      for (const bar of [...pageBars, ...collected]) byTime.set(bar.time, bar);
      collected.length = 0;
      collected.push(...[...byTime.values()].sort((a, b) => a.time - b.time));
      if (collected.length === before) break;
      const oldest = collected[0]?.time ?? 0;
      if (!oldest || (fromTime > 0 && oldest <= fromTime)) break;
      if (toTime > 0 && oldest - 1 >= toTime) break;
      toTime = oldest - 1;
    }
    const upper = input.toTime && input.toTime > 0 ? input.toTime : Number.POSITIVE_INFINITY;
    return collected
      .filter((bar) => bar.time >= fromTime && bar.time <= upper)
      .slice(-maxBars);
  }

  private async fetchPriceHistoryPage(
    terminalId: string,
    input: { symbol: string; timeframe: number; maxBars: number; fromTime?: number; toTime?: number },
  ): Promise<MetaRpcPriceBar[]> {
    const result = await this.http.get<{ bars?: Array<Record<string, unknown>> }>(
      this.platform,
      '/PriceHistory',
      terminalId,
      {
        symbol: input.symbol,
        timeframe: input.timeframe,
        fromTime: input.fromTime ?? 0,
        toTime: input.toTime ?? 0,
        maxBars: input.maxBars,
      },
    );
    const bars = result.bars ?? [];
    return bars
      .map((bar) => {
        const timeUtc = Number(bar.timeUtc ?? 0);
        return {
          time: normalizeUnixSeconds(Number(bar.time ?? 0)),
          open: Number(bar.open ?? 0),
          high: Number(bar.high ?? 0),
          low: Number(bar.low ?? 0),
          close: Number(bar.close ?? 0),
          ...(timeUtc > 0 ? { timeUtc: normalizeUnixSeconds(timeUtc) } : {}),
        };
      })
      .filter((bar) => bar.time > 0 && bar.close > 0)
      .sort((a, b) => a.time - b.time);
  }

  async accountSummary(terminalId: string): Promise<MetaRpcAccountSummary> {
    if (this.platform === 'MT4') {
      throw new Error('Account summary through MetaRPC is supported for MT5 accounts only.');
    }
    const result = await this.http.get<Record<string, unknown>>(this.platform, '/AccountSummary', terminalId);
    const rawMarginMode = result.accountMarginMode ?? result.marginMode;
    const marginMode = rawMarginMode === 2 || rawMarginMode === '2'
      || rawMarginMode === 'MRPC_ACCOUNT_MARGIN_MODE_RETAIL_HEDGING'
      ? 'HEDGING'
      : rawMarginMode === 0 || rawMarginMode === 1 || rawMarginMode === '0'
        || rawMarginMode === '1' || rawMarginMode === 'MRPC_ACCOUNT_MARGIN_MODE_RETAIL_NETTING'
        || rawMarginMode === 'MRPC_ACCOUNT_MARGIN_MODE_EXCHANGE'
        ? 'NETTING'
        : undefined;
    return {
      balance: Number(result.balance ?? result.accountBalance ?? 0) || undefined,
      equity: Number(result.equity ?? result.accountEquity ?? 0) || undefined,
      profit: Number(result.profit ?? result.accountProfit ?? 0) || undefined,
      margin: Number(result.margin ?? result.accountMargin ?? 0) || undefined,
      freeMargin: Number(result.freeMargin ?? result.marginFree ?? result.accountFreeMargin ?? 0) || undefined,
      currency: String(result.currency ?? result.accountCurrency ?? ''),
      marginMode,
    };
  }

  async symbolSpecification(terminalId: string, symbol: string): Promise<MetaRpcSymbolSpec> {
    const normalized = symbol.trim();
    const queries: Array<Record<string, string>> = [
      { symbolName: normalized },
      { symbol: normalized },
      { symbolNames: normalized },
    ];
    for (const query of queries) {
      try {
        const result = await this.http.get<unknown>(this.platform, '/SymbolParamsMany', terminalId, query);
        const spec = parseSymbolSpecification(normalized, result);
        if (spec) return spec;
      } catch {
        /* try next query shape */
      }
    }
    const tick = await this.symbolInfoTick(terminalId, normalized);
    const fallback = buildFallbackSymbolSpec(normalized, tick);
    if (fallback) return fallback;
    throw new Error('MetaRPC omitted the broker symbol specification.');
  }
}

export class MT4Adapter extends BaseMetaRpcAdapter {
  protected readonly platform = 'MT4' as const;
}

export class MT5Adapter extends BaseMetaRpcAdapter {
  protected readonly platform = 'MT5' as const;
}

function readMagicNumber(row: Record<string, unknown>): number | undefined {
  const value = Number(row.expertId ?? row.ExpertId ?? row.magicNumber ?? row.MagicNumber ?? row.magic ?? row.Magic);
  if (!Number.isInteger(value) || value <= 0) return undefined;
  return value;
}

function readOpenedOrderVolume(row: Record<string, unknown>): number {
  for (const key of ['volume', 'Volume', 'volumeInitial', 'VolumeInitial', 'lots', 'Lots']) {
    const n = Number(row[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
}

function readRowFloatingProfit(row: Record<string, unknown>): number | undefined {
  for (const key of [
    'profit',
    'Profit',
    'floatingProfit',
    'FloatingProfit',
    'unrealizedProfit',
    'UnrealizedProfit',
    'positionProfit',
    'PositionProfit',
    'accountProfit',
    'AccountProfit',
  ]) {
    const raw = row[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function mapOpenedOrderRow(row: Record<string, unknown>): MetaRpcPositionInfo {
  const typeRaw = row.type ?? row.Type ?? row.orderType ?? row.OrderType;
  const ticket = Number(row.ticket ?? row.Ticket ?? row.order ?? row.Order ?? 0);
  const symbol = String(row.symbol ?? row.Symbol ?? '').trim();
  const volume = readOpenedOrderVolume(row);
  let priceOpen = Number(
    row.priceOpen ?? row.PriceOpen ?? row.openPrice ?? row.OpenPrice ?? 0,
  );
  const priceCurrentRaw = row.priceCurrent ?? row.PriceCurrent ?? row.currentPrice ?? row.CurrentPrice;
  let priceCurrent = priceCurrentRaw !== undefined && priceCurrentRaw !== null
    ? Number(priceCurrentRaw)
    : Number.NaN;
  if (!Number.isFinite(priceCurrent) || priceCurrent <= 0) {
    const mark = Number(row.price ?? row.Price ?? 0);
    if (Number.isFinite(mark) && mark > 0 && (priceOpen <= 0 || Math.abs(mark - priceOpen) > 1e-12)) {
      priceCurrent = mark;
    } else {
      priceCurrent = Number.NaN;
    }
  }
  if (priceOpen <= 0) {
    const open = Number(row.price ?? row.Price ?? 0);
    if (Number.isFinite(open) && open > 0) priceOpen = open;
  }
  const stopLoss = Number(row.stopLoss ?? row.StopLoss ?? 0);
  const takeProfit = Number(row.takeProfit ?? row.TakeProfit ?? 0);
  const profit = readRowFloatingProfit(row);
  const commentRaw = row.comment ?? row.Comment;
  const comment = commentRaw === undefined || commentRaw === null ? undefined : String(commentRaw).trim();
  return {
    ticket,
    symbol,
    side: executionSideFromType(typeRaw),
    volume,
    priceOpen,
    priceCurrent: Number.isFinite(priceCurrent) && priceCurrent > 0 ? priceCurrent : undefined,
    stopLoss: stopLoss > 0 ? stopLoss : undefined,
    takeProfit: takeProfit > 0 ? takeProfit : undefined,
    profit,
    comment: comment || undefined,
    magicNumber: readMagicNumber(row),
    orderType: typeRaw !== undefined && typeRaw !== null && typeRaw !== '' ? formatMt5OrderTypeLabel(typeRaw) : undefined,
    pending: resolvePendingFlag(row, typeRaw),
  };
}

function resolvePendingFlag(row: Record<string, unknown>, typeRaw: unknown): boolean {
  const explicit = row.pending ?? row.Pending ?? row.isPending ?? row.IsPending ?? row.isOrder ?? row.IsOrder;
  if (explicit === true || explicit === 1 || explicit === 'true' || explicit === 'True') return true;
  if (explicit === false || explicit === 0 || explicit === 'false' || explicit === 'False') return false;
  if (typeRaw !== undefined && typeRaw !== null && typeRaw !== '') return isPendingMt5Type(typeRaw);
  return false;
}

function collectOpenedOrderRows(payload: unknown): Record<string, unknown>[] {
  const merged: Record<string, unknown>[] = [];
  const seen = new Set<number>();
  const push = (row: Record<string, unknown>) => {
    const ticket = Number(row.ticket ?? row.Ticket ?? row.order ?? row.Order ?? 0);
    if (ticket > 0) {
      if (seen.has(ticket)) return;
      seen.add(ticket);
    }
    merged.push(row);
  };
  if (Array.isArray(payload)) {
    for (const row of payload.filter(isRecord)) push(row);
    return merged;
  }
  if (!isRecord(payload)) return merged;
  for (const key of [
    'positionInfos',
    'PositionInfos',
    'orderInfos',
    'OrderInfos',
    'openedOrders',
    'OpenedOrders',
    'orders',
    'Orders',
    'positions',
    'Positions',
    'items',
  ]) {
    const value = payload[key];
    if (!Array.isArray(value)) continue;
    for (const row of value.filter(isRecord)) push(row);
  }
  return merged;
}

function mapPositionRows(payload: unknown): MetaRpcPositionInfo[] {
  const rows = collectPositionRows(payload);
  return rows
    .map((row) => {
      const type = String(row.type ?? row.Type ?? row.orderType ?? row.OrderType ?? '');
      const ticket = Number(row.ticket ?? row.Ticket ?? row.positionTicket ?? row.PositionTicket ?? row.position ?? row.deal ?? 0);
      const symbol = String(row.symbol ?? row.Symbol ?? '').trim();
      const volume = Number(row.volume ?? row.Volume ?? 0);
      const priceOpen = Number(row.priceOpen ?? row.PriceOpen ?? row.openPrice ?? row.OpenPrice ?? row.price ?? 0);
      const priceClose = Number(row.priceClose ?? row.PriceClose ?? row.closePrice ?? row.ClosePrice);
      const stopLoss = Number(row.stopLoss ?? row.StopLoss ?? 0);
      const takeProfit = Number(row.takeProfit ?? row.TakeProfit ?? 0);
      const profit = Number(row.profit ?? row.Profit ?? row.realizedProfit ?? row.RealizedProfit);
      const closeRaw = row.closeTimeUtc ?? row.CloseTimeUtc ?? row.closeTime ?? row.CloseTime ?? row.timeClose ?? row.TimeClose ?? row.time;
      const closedAt = historyTimeSeconds(closeRaw);
      const commentRaw = row.comment ?? row.Comment;
      const comment = typeof commentRaw === 'string' ? commentRaw.trim() : undefined;
      return {
        ticket,
        symbol,
        side: type === '1' ? 'SELL' : executionSideFromType(type),
        volume,
        priceOpen,
        priceClose: Number.isFinite(priceClose) && priceClose > 0 ? priceClose : undefined,
        stopLoss: stopLoss > 0 ? stopLoss : undefined,
        takeProfit: takeProfit > 0 ? takeProfit : undefined,
        profit: Number.isFinite(profit) ? profit : undefined,
        closedAt: closedAt && closedAt > 0 ? closedAt : undefined,
        comment: comment || undefined,
        magicNumber: readMagicNumber(row),
        orderType: type ? formatMt5OrderTypeLabel(type) : undefined,
      };
    })
    .filter((row) => row.ticket > 0 && row.symbol.length > 0);
}

function collectPositionRows(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter(isRecord);
  if (!isRecord(payload)) throw new Error('MetaRPC returned an invalid positions history response.');
  for (const key of ['historyPositions', 'HistoryPositions', 'historyPositionsList', 'positionInfos', 'positions', 'orders', 'deals', 'history', 'items']) {
    const value = payload[key];
    if (Array.isArray(value)) return value.filter(isRecord);
  }
  throw new Error('MetaRPC positions history response does not contain a positions list.');
}

function historyTimeSeconds(value: unknown): number | undefined {
  if (isRecord(value)) return historyTimeSeconds(value.seconds ?? value.Seconds);
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return normalizeUnixSeconds(numeric);
  if (typeof value === 'string') {
    const millis = Date.parse(value);
    if (Number.isFinite(millis)) return normalizeUnixSeconds(millis);
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}