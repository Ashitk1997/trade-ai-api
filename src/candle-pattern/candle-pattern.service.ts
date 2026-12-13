import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { PriceBar } from '../strategies/strategy.types';
import { CandlePatternTradeRecord } from './schemas/candle-pattern-trade.schema';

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
};

@Injectable()
export class CandlePatternService {
  private readonly logger = new Logger(CandlePatternService.name);

  constructor(
    @InjectModel(CandlePatternTradeRecord.name) private readonly trades: Model<CandlePatternTradeRecord>,
  ) {}

  async syncConfigFromAutoTrade(ownerId: string, enabled: boolean, symbol: string): Promise<void> {
    this.logger.log(`CANDLE_PATTERN config owner=${ownerId} enabled=${enabled} symbol=${symbol}`);
  }

  async persistBarProcessing(
    _ownerId: string,
    _symbol: string,
    _bars: PriceBar[],
    _m15?: PriceBar[],
  ): Promise<void> {}

  async reconcileOpenTrades(
    _ownerId: string,
    _accountId: string,
    _symbol: string,
    _tick: { bid: number; ask: number },
  ): Promise<void> {}

  async recordOpenTrade(input: OpenTradeInput | Record<string, unknown>): Promise<{ ok: boolean }> {
    const row = input as OpenTradeInput;
    await this.trades.create({
      ownerId: new Types.ObjectId(row.ownerId),
      accountId: new Types.ObjectId(row.accountId),
      symbol: row.symbol.trim().toUpperCase(),
      signalId: row.signalId ?? `cp:${Date.now()}`,
      zoneId: row.zoneId ?? 'CANDLE',
      side: row.side,
      volume: row.volume,
      mode: row.mode,
      ticket: row.ticket,
      entryPrice: row.entryPrice,
      status: 'OPEN',
    });
    return { ok: true };
  }

  closeFromJournal(input: {
    ownerId: string;
    accountId?: string;
    ticket: number;
    symbol?: string;
    exitPrice: number;
    exitReason: string;
  }): void {
    void this.trades
      .updateOne(
        { ownerId: new Types.ObjectId(input.ownerId), ticket: input.ticket, status: 'OPEN' },
        { $set: { status: 'CLOSED', exitPrice: input.exitPrice, exitReason: input.exitReason } },
      )
      .exec();
  }
}