import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { isGoldSymbol } from './news-order.util';
import { NewsMacroBarsService } from './news-macro-bars.service';

@Injectable()
export class NewsVolatilityService {
  constructor(
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly connections: MetaRpcConnectionService,
    private readonly macro: NewsMacroBarsService,
  ) {}

  async evaluateSpread(input: {
    ownerId: string;
    accountId?: string;
    symbol: string;
    maxSpreadPrice: number;
  }): Promise<{ allowed: boolean; spread?: number; reason?: string }> {
    if (!isGoldSymbol(input.symbol)) return { allowed: true };
    if (!(input.maxSpreadPrice > 0)) return { allowed: true };

    const account = await this.pickAccount(input.ownerId, input.accountId);
    if (!account?.terminalId || account.connectionStatus !== 'CONNECTED') {
      return { allowed: true, reason: 'No connected terminal for spread check.' };
    }

    try {
      const tick = await this.connections.symbolInfoTick(account.platform, account.terminalId, input.symbol.trim());
      const spread = Math.max(0, tick.ask - tick.bid);
      if (spread > input.maxSpreadPrice) {
        return {
          allowed: false,
          spread,
          reason: `Spread ${spread.toFixed(2)} exceeds limit ${input.maxSpreadPrice.toFixed(2)} on ${input.symbol}.`,
        };
      }
      return { allowed: true, spread };
    } catch {
      return { allowed: true, reason: 'Spread check skipped (tick unavailable).' };
    }
  }

  async evaluateVolatility(input: {
    maxRangeRatio: number;
  }): Promise<{ allowed: boolean; ratio?: number; reason?: string }> {
    if (!(input.maxRangeRatio > 1)) return { allowed: true };
    const now = Math.floor(Date.now() / 1000);
    const bars = await this.macro.loadBars('GC=F', '5m', now - 3 * 60 * 60, now + 60);
    if (bars.length < 8) return { allowed: true, reason: 'Volatility check skipped (insufficient bars).' };
    const ranges = bars.map((b, i, arr) => {
      const prev = arr[i - 1];
      if (!prev) return 0;
      return Math.abs(b.close - prev.close);
    }).filter((r) => r > 0);
    if (ranges.length < 6) return { allowed: true };
    const recent = ranges.slice(-3);
    const baseline = ranges.slice(0, -3);
    const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length;
    const baseAvg = baseline.reduce((a, b) => a + b, 0) / baseline.length || recentAvg;
    const ratio = baseAvg > 0 ? recentAvg / baseAvg : 1;
    if (ratio > input.maxRangeRatio) {
      return {
        allowed: false,
        ratio,
        reason: `Gold 5m volatility expansion ${ratio.toFixed(2)}× exceeds limit ${input.maxRangeRatio.toFixed(2)}×.`,
      };
    }
    return { allowed: true, ratio };
  }

  private async pickAccount(ownerId: string, accountId?: string) {
    const oid = new Types.ObjectId(ownerId);
    if (accountId && isValidObjectId(accountId)) {
      return this.accounts
        .findOne({ _id: new Types.ObjectId(accountId), ownerId: oid, platform: 'MT5' })
        .lean()
        .exec();
    }
    return this.accounts
      .findOne({ ownerId: oid, platform: 'MT5', connectionStatus: 'CONNECTED', terminalId: { $exists: true } })
      .lean()
      .exec();
  }
}