import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { PriceBar } from '../strategies/strategy.types';
import { ZoneBasketConfigRecord } from './schemas/zone-basket-config.schema';
import { ZoneBasketTradeRecord } from './schemas/zone-basket-trade.schema';

type OpenTradeInput = {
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
};

@Injectable()
export class ZoneBasketService {
  private readonly logger = new Logger(ZoneBasketService.name);

  constructor(
    @InjectModel(ZoneBasketTradeRecord.name) private readonly trades: Model<ZoneBasketTradeRecord>,
    @InjectModel(ZoneBasketConfigRecord.name) private readonly configs: Model<ZoneBasketConfigRecord>,
  ) {}

  async syncConfigFromAutoTrade(ownerId: string, enabled: boolean, symbol: string): Promise<void> {
    await this.configs.findOneAndUpdate(
      { ownerId: new Types.ObjectId(ownerId) },
      { $set: { enabled, symbol: symbol.trim().toUpperCase() } },
      { upsert: true },
    ).exec();
    this.logger.log(`ZONE_BASKET config owner=${ownerId} enabled=${enabled} symbol=${symbol}`);
  }

  async persistBarProcessing(_ownerId: string, _symbol: string, _bars: PriceBar[]): Promise<void> {}

  async reconcileOpenTrades(
    _ownerId: string,
    _accountId: string,
    _symbol: string,
    _tick: { bid: number; ask: number },
  ): Promise<void> {}

  async recordOpenTrade(input: OpenTradeInput | Record<string, unknown>): Promise<{ ok: boolean; reason?: string }> {
    const row = input as OpenTradeInput;
    const ownerOid = new Types.ObjectId(row.ownerId);
    const symbol = row.symbol.trim().toUpperCase();
    const open = await this.trades.findOne({ ownerId: ownerOid, symbol, status: 'OPEN' }).exec();
    if (open) {
      return { ok: false, reason: 'MAX_ONE_OPEN' };
    }
    await this.trades.create({
      ownerId: ownerOid,
      accountId: new Types.ObjectId(row.accountId),
      symbol,
      signalId: row.signalId ?? `zb:${Date.now()}`,
      zoneId: row.zoneId ?? 'ZB',
      side: row.side,
      volume: row.volume,
      mode: row.mode,
      ticket: row.ticket,
      entryPrice: row.entryPrice,
      plannedStopLoss: row.plannedStopLoss,
      plannedTakeProfit: row.plannedTakeProfit,
      status: 'OPEN',
    });
    return { ok: true };
  }

  closeFromJournal(input: {
    ownerId: string;
    accountId: string;
    ticket: number;
    symbol: string;
    exitPrice: number;
    exitReason: string;
  }): void {
    void this.trades
      .updateOne(
        {
          ownerId: new Types.ObjectId(input.ownerId),
          ticket: input.ticket,
          status: 'OPEN',
        },
        {
          $set: {
            status: 'CLOSED',
            exitPrice: input.exitPrice,
            exitReason: input.exitReason,
          },
        },
      )
      .exec();
  }

  async dashboard(ownerId: string) {
    const ownerOid = new Types.ObjectId(ownerId);
    const [config, openTrades, recentTrades] = await Promise.all([
      this.configs.findOne({ ownerId: ownerOid }).lean().exec(),
      this.trades.countDocuments({ ownerId: ownerOid, status: 'OPEN' }).exec(),
      this.trades.find({ ownerId: ownerOid }).sort({ updatedAt: -1 }).limit(12).lean().exec(),
    ]);
    return {
      enabled: config?.enabled ?? false,
      symbol: config?.symbol ?? 'XAUUSD',
      openTrades,
      recentTrades,
    };
  }

  async listTrades(ownerId: string, limit = 50) {
    return this.trades
      .find({ ownerId: new Types.ObjectId(ownerId) })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec();
  }
}