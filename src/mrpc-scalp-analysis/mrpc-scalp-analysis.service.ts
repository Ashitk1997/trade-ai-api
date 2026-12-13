import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { NewsRiskFilterService } from '../news';
import { mergeStrategyParams } from '../strategies/strategy-catalog';
import { PriceBar } from '../strategies/strategy.types';
import { readXauusdMrpcScalpConfig } from '../strategies/xauusd-mrpc-scalp/xauusd-mrpc-scalp.config';
import {
  analyzeXauusdMrpcScalp,
  buildXauusdMrpcScalpBacktestReport,
  loadXauusdMrpcScalpBarSet,
  scanXauusdMrpcScalpSetups,
  simulateXauusdMrpcScalpLadder,
  XAUUSD_MRPC_SCALP_ID,
} from '../strategies/xauusd-mrpc-scalp/xauusd-mrpc-scalp.strategy';
import { ScalpSignalLifecycle, XauusdMrpcScalpStructuredSignal } from '../strategies/xauusd-mrpc-scalp/xauusd-mrpc-scalp.types';
import { MrpcScalpAnalyzeDto, MrpcScalpBacktestDto } from './dto/mrpc-scalp-analysis.dto';
import { MrpcScalpSignalRecord } from './schemas/mrpc-scalp-signal.schema';

const MIN_BACKTEST_M5_BARS = 8_640;

@Injectable()
export class MrpcScalpAnalysisService {
  private readonly logger = new Logger(MrpcScalpAnalysisService.name);

  constructor(
    @InjectModel(MrpcScalpSignalRecord.name) private readonly signals: Model<MrpcScalpSignalRecord>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly connections: MetaRpcConnectionService,
    private readonly newsRisk: NewsRiskFilterService,
  ) {}

  async analyze(ownerId: string, input: MrpcScalpAnalyzeDto) {
    const account = await this.requireConnectedAccount(ownerId, input.accountId);
    const cfg = readXauusdMrpcScalpConfig();
    const symbol = (input.symbol ?? cfg.symbol).trim().toUpperCase();
    const params = mergeStrategyParams(XAUUSD_MRPC_SCALP_ID, input.params);
    const barSet = await loadXauusdMrpcScalpBarSet((tf, max) => this.loadBars(account, symbol, tf, max));
    const tick = await this.connections.symbolInfoTick(account.platform, account.terminalId!, symbol);
    const newsStatus = await this.resolveNewsStatus(ownerId);
    const structured = analyzeXauusdMrpcScalp({
      symbol,
      bars: barSet,
      params,
      bid: tick.bid,
      ask: tick.ask,
      newsStatus,
    });
    await this.persistIfTradeable(ownerId, symbol, structured);
    await this.refreshOpenSignalOutcomes(ownerId, symbol, tick.bid, tick.ask);
    return { symbol, analysis: structured, bid: tick.bid, ask: tick.ask, spread: tick.ask - tick.bid };
  }

  async listSignals(ownerId: string, symbol?: string, limit = 50) {
    const cfg = readXauusdMrpcScalpConfig();
    const sym = (symbol ?? cfg.symbol).trim().toUpperCase();
    return this.signals
      .find({ ownerId: new Types.ObjectId(ownerId), symbol: sym })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec();
  }

  async runBacktest(ownerId: string, input: MrpcScalpBacktestDto) {
    const account = await this.requireConnectedAccount(ownerId, input.accountId);
    const cfg = readXauusdMrpcScalpConfig();
    const symbol = (input.symbol ?? cfg.symbol).trim().toUpperCase();
    const params = mergeStrategyParams(XAUUSD_MRPC_SCALP_ID, input.params);
    const maxBars = Math.max(MIN_BACKTEST_M5_BARS, input.maxBars ?? MIN_BACKTEST_M5_BARS);
    const barSet = await loadXauusdMrpcScalpBarSet((tf, max) => this.loadBars(account, symbol, tf, max));
    if (barSet.m5.length < 500) {
      throw new BadRequestException('Not enough MRPC history for backtest (need ~30 days M5).');
    }
    const spread = input.spreadPoints ?? 0.35;
    const setups = scanXauusdMrpcScalpSetups(barSet, params, symbol, spread);
    const trades = setups.map((s) => simulateXauusdMrpcScalpLadder(s, barSet.m5, symbol));
    const report = buildXauusdMrpcScalpBacktestReport(
      trades,
      spread,
      input.commissionPointsPerTrade ?? 0.05,
    );
    return {
      symbol,
      barsUsed: barSet.m5.length,
      setups: setups.length,
      report,
      trades: trades.slice(0, 150),
    };
  }

  private async persistIfTradeable(ownerId: string, symbol: string, structured: XauusdMrpcScalpStructuredSignal) {
    if (structured.signal === 'NO_TRADE' || !structured.setupKey) return;
    const signalId = `mrpc:${structured.setupKey}`;
    const exists = await this.signals.findOne({ signalId }).exec();
    if (exists) return;
    await this.signals.create({
      ownerId: new Types.ObjectId(ownerId),
      symbol,
      signalId,
      side: structured.signal,
      lifecycle: 'NEW',
      setupKey: structured.setupKey,
      confidence: structured.confidence,
      payload: structured as unknown as Record<string, unknown>,
    });
  }

  private async refreshOpenSignalOutcomes(ownerId: string, symbol: string, bid: number, ask: number) {
    const open = await this.signals
      .find({
        ownerId: new Types.ObjectId(ownerId),
        symbol,
        lifecycle: { $in: ['NEW', 'CONFIRMED', 'ACTIVE'] },
        side: { $in: ['BUY', 'SELL'] },
      })
      .limit(30)
      .exec();
    for (const row of open) {
      const payload = row.payload as unknown as XauusdMrpcScalpStructuredSignal;
      if (!payload.entry || !payload.stopLoss || !payload.takeProfit?.tp1) continue;
      const side = row.side as 'BUY' | 'SELL';
      const px = side === 'BUY' ? bid : ask;
      let lifecycle: ScalpSignalLifecycle | null = null;
      if (side === 'BUY') {
        if (px <= payload.stopLoss) lifecycle = 'SL_HIT';
        else if (px >= (payload.takeProfit.tp3 ?? 0)) lifecycle = 'TP3_HIT';
        else if (px >= (payload.takeProfit.tp2 ?? 0)) lifecycle = 'TP2_HIT';
        else if (px >= payload.takeProfit.tp1) lifecycle = 'TP1_HIT';
        else if (Math.abs(px - payload.entry) < 0.05) lifecycle = 'ACTIVE';
        else lifecycle = 'CONFIRMED';
      } else {
        if (px >= payload.stopLoss) lifecycle = 'SL_HIT';
        else if (px <= (payload.takeProfit.tp3 ?? 0)) lifecycle = 'TP3_HIT';
        else if (px <= (payload.takeProfit.tp2 ?? 0)) lifecycle = 'TP2_HIT';
        else if (px <= payload.takeProfit.tp1) lifecycle = 'TP1_HIT';
        else if (Math.abs(px - payload.entry) < 0.05) lifecycle = 'ACTIVE';
        else lifecycle = 'CONFIRMED';
      }
      if (lifecycle && lifecycle !== row.lifecycle) {
        row.lifecycle = lifecycle;
        await row.save();
      }
    }
  }

  private async resolveNewsStatus(ownerId: string): Promise<XauusdMrpcScalpStructuredSignal['newsStatus']> {
    const cfg = readXauusdMrpcScalpConfig();
    if (!cfg.newsFilterEnabled) return 'CLEAR';
    try {
      const decision = await this.newsRisk.evaluateForOwner(ownerId);
      if (decision.status === 'TRADING_BLOCKED') return 'BLOCKED';
      if (decision.status === 'NEWS_WARNING') return 'WARNING';
      return 'CLEAR';
    } catch (error) {
      this.logger.warn(`News status unknown: ${error instanceof Error ? error.message : error}`);
      return 'UNKNOWN';
    }
  }

  private async requireConnectedAccount(ownerId: string, accountId: string) {
    if (!isValidObjectId(accountId)) throw new BadRequestException('Invalid account id.');
    const account = await this.accounts.findOne({
      _id: new Types.ObjectId(accountId),
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!account) throw new NotFoundException('Broker account not found.');
    if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      throw new BadRequestException('Connect an MT5 account via MetaRPC first.');
    }
    return account;
  }

  private async loadBars(account: BrokerAccount, symbol: string, timeframe: number, maxBars: number): Promise<PriceBar[]> {
    return this.connections.priceHistory(account.platform, account.terminalId!, { symbol, timeframe, maxBars });
  }
}