import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { mergeStrategyParams } from '../strategies/strategy-catalog';
import { PriceBar } from '../strategies/strategy.types';
import {
  buildRangeTradingBacktestReport,
  evaluateRangeTradingLive,
  latestActiveRange,
  RangeTradingSetup,
  scanRangeTradingSetups,
  simulateRangeTradingTrades,
} from '../strategies/range-trading.strategy';
import { RangeBacktestResultRecord } from './schemas/range-backtest-result.schema';
import { RangeExecutionLogRecord } from './schemas/range-execution-log.schema';
import { RangeSignalRecord } from './schemas/range-signal.schema';
import { RangeStrategyConfigRecord } from './schemas/range-strategy-config.schema';
import { RangeTradeRecord } from './schemas/range-trade.schema';
import { RangeZoneRecord } from './schemas/range-zone.schema';
import { RangeBacktestDto, UpsertRangeStrategyConfigDto } from './dto/range-trading.dto';

const THREE_MONTHS_M5_BARS = 26_000;

@Injectable()
export class RangeTradingService {
  private readonly logger = new Logger(RangeTradingService.name);

  constructor(
    @InjectModel(RangeZoneRecord.name) private readonly zones: Model<RangeZoneRecord>,
    @InjectModel(RangeSignalRecord.name) private readonly signals: Model<RangeSignalRecord>,
    @InjectModel(RangeTradeRecord.name) private readonly trades: Model<RangeTradeRecord>,
    @InjectModel(RangeStrategyConfigRecord.name) private readonly configs: Model<RangeStrategyConfigRecord>,
    @InjectModel(RangeBacktestResultRecord.name) private readonly backtests: Model<RangeBacktestResultRecord>,
    @InjectModel(RangeExecutionLogRecord.name) private readonly execLogs: Model<RangeExecutionLogRecord>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly connections: MetaRpcConnectionService,
  ) {}

  async getConfig(ownerId: string) {
    const row = await this.configs.findOne({ ownerId: new Types.ObjectId(ownerId) }).exec();
    if (!row) {
      return {
        enabled: false,
        symbol: 'XAUUSD',
        timeframe: 5,
        tradingMode: 'BOTH',
        params: mergeStrategyParams('RANGE_TRADING', {}),
      };
    }
    return this.publicConfig(row);
  }

  async upsertConfig(ownerId: string, input: UpsertRangeStrategyConfigDto) {
    const params = mergeStrategyParams('RANGE_TRADING', input.params);
    const payload = {
      ownerId: new Types.ObjectId(ownerId),
      symbol: (input.symbol ?? 'XAUUSD').trim().toUpperCase(),
      timeframe: input.timeframe ?? 5,
      enabled: input.enabled ?? true,
      tradingMode: input.tradingMode ?? 'BOTH',
      params,
    };
    const row = await this.configs.findOneAndUpdate(
      { ownerId: payload.ownerId },
      { $set: payload },
      { upsert: true, returnDocument: 'after' },
    ).exec();
    return this.publicConfig(row!);
  }

  async activeZone(ownerId: string, symbol = 'XAUUSD') {
    const persisted = await this.zones
      .findOne({ ownerId: new Types.ObjectId(ownerId), symbol, status: 'ACTIVE' })
      .sort({ updatedAt: -1 })
      .exec();
  if (persisted) return persisted;
    return null;
  }

  async dashboard(ownerId: string, accountId: string) {
    const account = await this.requireAccount(ownerId, accountId);
    const config = await this.getConfig(ownerId);
    const params = config.params;
    const symbol = config.symbol;
    const bars = await this.loadBars(account, symbol, config.timeframe, 300);
    const tick = await this.connections.symbolInfoTick(account.platform, account.terminalId!, symbol);
    const zoneMem = latestActiveRange(bars, params);
    const evaluation = evaluateRangeTradingLive({
      symbol,
      params,
      bars,
      bid: tick.bid,
      ask: tick.ask,
    });
    const setups = scanRangeTradingSetups(bars, params, symbol, Math.max(0, tick.ask - tick.bid));
    const zone = zoneMem ?? (await this.activeZone(ownerId, symbol));
    return {
      symbol,
      timeframe: config.timeframe,
      enabled: config.enabled,
      tradingMode: config.tradingMode,
      activeZone: zone,
      liveSignal: evaluation,
      recentSetups: setups.slice(-5),
      stats: {
        totalSignals: setups.length,
        buySignals: setups.filter((s) => s.side === 'BUY').length,
        sellSignals: setups.filter((s) => s.side === 'SELL').length,
      },
    };
  }

  async scanAndPersist(ownerId: string, accountId: string, symbol = 'XAUUSD') {
    const account = await this.requireAccount(ownerId, accountId);
    const config = await this.getConfig(ownerId);
    const sym = symbol.trim().toUpperCase();
    const bars = await this.loadBars(account, sym, config.timeframe ?? 5, 320);
    await this.persistBarProcessing(ownerId, sym, bars);
    const zone = await this.activeZone(ownerId, sym);
    const signals = await this.listSignals(ownerId, sym, 12);
    return { symbol: sym, zone, recentSignals: signals.slice(0, 8) };
  }

  async persistBarProcessing(ownerId: string, symbol: string, bars: PriceBar[]) {
    const config = await this.getConfig(ownerId);
    const params = config.params;
    const spread = 0.35;
    const setups = scanRangeTradingSetups(bars, params, symbol, spread);
    const zone = latestActiveRange(bars, params);
    if (zone) {
      await this.zones.findOneAndUpdate(
        { zoneId: zone.zoneId },
        {
          $set: {
            ownerId: new Types.ObjectId(ownerId),
            symbol,
            zoneId: zone.zoneId,
            support: zone.support,
            resistance: zone.resistance,
            atr: zone.atr,
            fromTime: zone.fromTime,
            toTime: zone.toTime,
            status: zone.status,
            tradesInZone: zone.tradesInZone,
          },
        },
        { upsert: true },
      ).exec();
    }
    await this.persistSignals(ownerId, symbol, setups);
  }

  async runBacktest(ownerId: string, input: RangeBacktestDto) {
    const account = await this.requireAccount(ownerId, input.accountId);
    const config = await this.getConfig(ownerId);
    const symbol = (input.symbol ?? config.symbol).trim().toUpperCase();
    const params = mergeStrategyParams('RANGE_TRADING', input.params ?? config.params);
    const maxBars = input.maxBars ?? THREE_MONTHS_M5_BARS;
    const bars = await this.loadBars(account, symbol, 5, maxBars);
    const spread = input.spreadPoints ?? 0.35;
    const setups = scanRangeTradingSetups(bars, params, symbol, spread);
    const trades = simulateRangeTradingTrades(bars, setups);
    const report = buildRangeTradingBacktestReport(trades, setups, {
      spreadPoints: spread,
      commissionPointsPerTrade: input.commissionPointsPerTrade ?? 0.05,
    });
    const saved = await this.backtests.create({
      ownerId: new Types.ObjectId(ownerId),
      symbol,
      timeframe: 5,
      report: report as unknown as Record<string, unknown>,
      fromTime: bars[0]?.time,
      toTime: bars.at(-1)?.time,
      barsUsed: bars.length,
    });
    await this.logExecution(ownerId, account._id, symbol, undefined, 'BACKTEST', `Backtest completed: ${report.totalTrades} trades.`);
    return { id: String(saved._id), symbol, barsUsed: bars.length, report, trades: trades.slice(0, 200) };
  }

  async listSignals(ownerId: string, symbol: string, limit = 50) {
    return this.signals
      .find({ ownerId: new Types.ObjectId(ownerId), symbol })
      .sort({ signalTime: -1 })
      .limit(limit)
      .lean()
      .exec();
  }

  async listTrades(ownerId: string, symbol: string, limit = 50) {
    return this.trades
      .find({ ownerId: new Types.ObjectId(ownerId), symbol })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec();
  }

  async listBacktests(ownerId: string, limit = 10) {
    return this.backtests
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec();
  }

  async listExecutionLogs(ownerId: string, symbol: string, limit = 100) {
    return this.execLogs
      .find({ ownerId: new Types.ObjectId(ownerId), symbol })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec();
  }

  async recordOpenTrade(input: {
    ownerId: string;
    accountId: string;
    symbol: string;
    signalId?: string;
    zoneId?: string;
    side: 'BUY' | 'SELL';
    volume: number;
    mode: 'PAPER' | 'LIVE';
    ticket?: number;
    entryPrice?: number;
    plannedStopLoss?: number;
    plannedTakeProfit?: number;
  }): Promise<{ ok: boolean; reason?: string; tradeId?: string }> {
    const ownerOid = new Types.ObjectId(input.ownerId);
    const open = await this.trades.findOne({
      ownerId: ownerOid,
      symbol: input.symbol.trim().toUpperCase(),
      status: 'OPEN',
    }).exec();
    if (open) {
      await this.logExecution(
        input.ownerId,
        input.accountId,
        input.symbol,
        input.signalId,
        'WARN',
        'Skipped duplicate open: one position per symbol.',
        { existingTradeId: String(open._id) },
      );
      return { ok: false, reason: 'MAX_ONE_OPEN' };
    }

    const trade = await this.trades.create({
      ownerId: ownerOid,
      accountId: new Types.ObjectId(input.accountId),
      symbol: input.symbol.trim().toUpperCase(),
      signalId: input.signalId ?? `manual:${Date.now()}`,
      zoneId: input.zoneId ?? 'unknown',
      side: input.side,
      volume: input.volume,
      mode: input.mode,
      ticket: input.ticket,
      entryPrice: input.entryPrice,
      status: 'OPEN',
    });

    if (input.signalId) {
      await this.signals.updateOne(
        { signalId: input.signalId },
        { $set: { executed: true } },
      ).exec();
    }

    await this.logExecution(
      input.ownerId,
      input.accountId,
      input.symbol,
      input.signalId,
      'ORDER',
      `${input.mode} ${input.side} ${input.volume} @ ${input.entryPrice ?? '—'} ticket ${input.ticket ?? '—'}`,
      { tradeId: String(trade._id) },
    );

    return { ok: true, tradeId: String(trade._id) };
  }

  async syncConfigFromAutoTrade(ownerId: string, enabled: boolean, symbol: string) {
    await this.configs.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId) },
      {
        $set: { enabled, symbol: symbol.trim().toUpperCase() },
        $setOnInsert: {
          timeframe: 5,
          tradingMode: 'BOTH',
          params: mergeStrategyParams('RANGE_TRADING', {}),
        },
      },
      { upsert: true },
    ).exec();
  }

  private async persistSignals(ownerId: string, symbol: string, setups: RangeTradingSetup[]) {
    for (const setup of setups) {
      await this.signals.findOneAndUpdate(
        { signalId: setup.signalId },
        {
          $setOnInsert: {
            ownerId: new Types.ObjectId(ownerId),
            symbol,
            signalId: setup.signalId,
            zoneId: setup.zoneId,
            side: setup.side,
            kind: setup.kind,
            signalTime: setup.signalTime,
            entryTime: setup.entryTime,
            entryPrice: setup.entryPrice,
            stopLoss: setup.stopLoss,
            takeProfit: setup.takeProfit1,
            reason: setup.reason,
            executed: false,
          },
        },
        { upsert: true },
      ).exec();
    }
  }

  private async logExecution(
    ownerId: string,
    accountId: Types.ObjectId | string,
    symbol: string,
    signalId: string | undefined,
    level: string,
    message: string,
    meta?: Record<string, unknown>,
  ) {
    await this.execLogs.create({
      ownerId: new Types.ObjectId(ownerId),
      accountId: new Types.ObjectId(accountId),
      symbol,
      signalId,
      level,
      message,
      meta,
    });
  }

  async reconcileOpenTrades(
    _ownerId: string,
    _accountId: string,
    _symbol: string,
    _tick: { bid: number; ask: number },
  ): Promise<void> {}

  async closeFromJournal(input: {
    ownerId: string;
    accountId: string;
    ticket: number;
    symbol: string;
    exitPrice: number;
    exitReason: string;
  }): Promise<void> {
    await this.trades
      .updateOne(
        {
          ownerId: new Types.ObjectId(input.ownerId),
          ticket: input.ticket,
          status: 'OPEN',
        },
        { $set: { status: 'CLOSED', exitPrice: input.exitPrice } },
      )
      .exec();
  }

  private async requireAccount(ownerId: string, accountId: string) {
    if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
    const account = await this.accounts.findOne({
      _id: accountId,
      ownerId: new Types.ObjectId(ownerId),
      connectionStatus: 'CONNECTED',
    }).exec();
    if (!account?.terminalId) throw new NotFoundException('Connect an MT5 account first.');
    return account;
  }

  private async loadBars(
    account: { platform: 'MT4' | 'MT5'; terminalId?: string },
    symbol: string,
    timeframe: number,
    maxBars: number,
  ): Promise<PriceBar[]> {
    return this.connections.priceHistory(account.platform, account.terminalId!, {
      symbol,
      timeframe,
      maxBars,
    });
  }

  private publicConfig(row: RangeStrategyConfigRecord) {
    return {
      enabled: row.enabled,
      symbol: row.symbol,
      timeframe: row.timeframe,
      tradingMode: row.tradingMode,
      params: row.params,
      updatedAt: (row as RangeStrategyConfigRecord & { updatedAt?: Date }).updatedAt,
    };
  }
}
