import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { BrokerAccount, BrokerAccountDocument } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { buildFallbackSymbolSpec } from '../brokers/symbol-spec';
import { MetaRpcSymbolSpec } from '../brokers/metarpc.types';
import { StrategyAssignment, StrategyAssignmentDocument } from '../strategies/strategy-assignment.schema';
import { TradeJournal } from '../auto-trade/trade-journal.schema';
import { istPeriodStart } from '../auto-trade/trade-journal.service';
import { PaperRiskCheckDto } from './dto/paper-risk-check.dto';
import { evaluatePaperRisk, PaperRiskDecision, RiskBook, RiskLimits, RiskOrderIntent } from './risk-engine';

export interface PaperCheckPreparation {
  decision: PaperRiskDecision;
  limits: RiskLimits;
  book: RiskBook;
  spec?: MetaRpcSymbolSpec;
  intent: RiskOrderIntent;
  accountId: string;
  strategyId: string;
  strategyVersion: number;
  magicNumber: number;
}

@Injectable()
export class RiskValidationService {
  private readonly logger = new Logger(RiskValidationService.name);

  constructor(
    @InjectModel(StrategyAssignment.name) private readonly assignments: Model<StrategyAssignment>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    @InjectModel(TradeJournal.name) private readonly journals: Model<TradeJournal>,
    private readonly connections: MetaRpcConnectionService,
  ) {}

  async checkAssignment(ownerId: string, assignmentId: string, input: PaperRiskCheckDto): Promise<PaperRiskDecision> {
    const prepared = await this.preparePaperCheck(ownerId, assignmentId, input);
    return prepared.decision;
  }

  async preparePaperCheck(ownerId: string, assignmentId: string, input: PaperRiskCheckDto): Promise<PaperCheckPreparation> {
    const assignment = await this.requireAssignment(ownerId, assignmentId);
    const account = await this.requireAccount(ownerId, String(assignment.accountId));
    const symbol = input.symbol.trim().toUpperCase();
    const broker = await this.loadBrokerContext(account, symbol);
    const history = await this.loadDayActivity(ownerId, String(account._id));
    const book = this.buildBook(account, broker, history);
    const limits: RiskLimits = {
      enabled: account.enabled !== false && assignment.enabled,
      tradingAllowed: account.tradingAllowed === true,
      tradingMode: account.tradingMode === 'LIVE' || assignment.tradingMode === 'LIVE' ? 'LIVE' : 'PAPER_TRADING',
      liveTradingEnabled: account.liveTradingEnabled === true || assignment.liveTradingEnabled === true,
      riskPercent: assignment.risk.riskPercent,
      maxOpenPositions: assignment.risk.maxOpenPositions,
      maxDailyTrades: assignment.risk.maxDailyTrades,
      maxDailyLoss: assignment.risk.maxDailyLoss,
      maxSymbolExposureLots: assignment.risk.maxSymbolExposureLots,
      maxSpreadPoints: assignment.risk.maxSpreadPoints,
      requireStopLoss: assignment.risk.requireStopLoss,
      requireTakeProfit: assignment.risk.requireTakeProfit,
      symbols: assignment.symbols,
      timeframes: assignment.timeframes,
    };
    const intent: RiskOrderIntent = {
      symbol,
      direction: input.direction,
      entryPrice: input.entryPrice ?? 0,
      stopLoss: input.stopLoss,
      takeProfit: input.takeProfit,
      timeframe: input.timeframe,
    };
    const decision = evaluatePaperRisk({
      limits,
      book,
      spec: broker.spec ?? emptySpec(symbol),
      intent,
    });
    if (!broker.spec) {
      decision.approved = false;
      decision.volume = undefined;
      decision.riskAmount = undefined;
      if (!decision.reasons.includes('Broker symbol specification is unavailable.')) {
        decision.reasons.unshift('Broker symbol specification is unavailable.');
      }
    }
    this.logger.log(
      `risk_check assignmentId=${assignment.id} accountId=${String(account._id)} symbol=${symbol} approved=${decision.approved} orderSent=false`,
    );
    return {
      decision,
      limits,
      book,
      spec: broker.spec,
      intent,
      accountId: String(account._id),
      strategyId: assignment.strategyKey,
      strategyVersion: assignment.strategyVersion,
      magicNumber: assignment.execution?.magicNumber ?? 0,
    };
  }

  private async loadBrokerContext(account: BrokerAccountDocument, symbol: string): Promise<{
    spec?: MetaRpcSymbolSpec;
    equity?: number;
    currency?: string;
    floatingProfit?: number;
    openPositions: number;
    symbolExposureLots: number;
  }> {
    if (account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      return { openPositions: 0, symbolExposureLots: 0 };
    }
    try {
      const [spec, summary, positions] = await Promise.all([
        this.connections.symbolSpecification(account.platform, account.terminalId, symbol),
        this.connections.accountSummary(account.platform, account.terminalId),
        this.connections.listPositions(account.platform, account.terminalId),
      ]);
      const symbolPositions = positions.filter((row) => row.symbol.toUpperCase() === symbol);
      return {
        spec,
        equity: summary.equity,
        currency: summary.currency,
        floatingProfit: summary.profit,
        openPositions: positions.length,
        symbolExposureLots: symbolPositions.reduce((sum, row) => sum + row.volume, 0),
      };
    } catch (error) {
      this.logger.warn(
        `risk_check broker read failed accountId=${account.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      try {
        const tick = await this.connections.symbolInfoTick(account.platform, account.terminalId, symbol);
        const spec = buildFallbackSymbolSpec(symbol, tick);
        if (spec) {
          return {
            spec,
            openPositions: 0,
            symbolExposureLots: 0,
            equity: account.equity,
            currency: account.currency,
          };
        }
      } catch {
        /* no tick */
      }
      return { openPositions: 0, symbolExposureLots: 0 };
    }
  }

  private buildBook(
    account: BrokerAccountDocument,
    broker: { equity?: number; currency?: string; floatingProfit?: number; openPositions: number; symbolExposureLots: number },
    history: { tradesToday: number; realizedLoss: number },
  ): RiskBook {
    const floatingLoss = broker.floatingProfit !== undefined && broker.floatingProfit < 0 ? Math.abs(broker.floatingProfit) : 0;
    return {
      equity: broker.equity ?? account.equity ?? 0,
      accountCurrency: broker.currency || account.currency || '',
      openPositions: broker.openPositions,
      tradesToday: history.tradesToday,
      dailyLoss: history.realizedLoss + floatingLoss,
      symbolExposureLots: broker.symbolExposureLots,
    };
  }

  private async loadDayActivity(ownerId: string, accountId: string) {
    const rows = await this.journals.find({
      ownerId: new Types.ObjectId(ownerId),
      accountId: new Types.ObjectId(accountId),
      openedAt: { $gte: istPeriodStart('day') },
    }).exec();
    const realizedLoss = rows.reduce((sum, row) => sum + (typeof row.usd === 'number' && row.usd < 0 ? Math.abs(row.usd) : 0), 0);
    return { tradesToday: rows.length, realizedLoss };
  }

  private async requireAssignment(ownerId: string, assignmentId: string) {
    if (!isValidObjectId(assignmentId)) throw new NotFoundException('Strategy assignment not found.');
    const assignment = await this.assignments.findOne({
      _id: assignmentId,
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!assignment) throw new NotFoundException('Strategy assignment not found.');
    return assignment as StrategyAssignmentDocument;
  }

  private async requireAccount(ownerId: string, accountId: string) {
    if (!isValidObjectId(accountId)) throw new NotFoundException('Broker account not found.');
    const account = await this.accounts.findOne({
      _id: accountId,
      ownerId: new Types.ObjectId(ownerId),
    }).exec();
    if (!account) throw new NotFoundException('Broker account not found.');
    return account as BrokerAccountDocument;
  }
}

function emptySpec(symbol: string): MetaRpcSymbolSpec {
  return {
    symbol,
    point: 0,
    tickSize: 0,
    tickValue: 0,
    contractSize: 0,
    volumeMin: 0,
    volumeMax: 0,
    volumeStep: 0,
  };
}
