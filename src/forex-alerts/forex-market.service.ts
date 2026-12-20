import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { resolveBrokerSymbol } from '../brokers/broker-symbol.util';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { PriceBar } from '../strategies/strategy.types';
import { User } from '../users/user.schema';
import { toMt5Timeframe } from './forex-alert-strategies';
import { Tick } from './forex-alert-rules';

type OwnerAccount = Pick<BrokerAccount, 'platform' | 'terminalId' | 'symbolMap' | 'symbolSuffix'>;

const ACCOUNT_TTL_MS = 60_000;

/**
 * Candles and prices for the forex alerts from the owner's (super_admin) connected MT5 account, a paper account
 * first, as the strategy performance page does. Customers need no MT5 account for alerts.
 */
@Injectable()
export class ForexMarketService {
  private account?: { at: number; value: OwnerAccount | null };

  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly connections: MetaRpcConnectionService,
  ) {}

  /** Null when the owner has no connected MT5 account. */
  async ownerAccount(): Promise<OwnerAccount | null> {
    if (this.account && Date.now() - this.account.at < ACCOUNT_TTL_MS) return this.account.value;
    const owners = await this.users.find({ role: 'super_admin' }).select('_id').lean().exec();
    const rows = owners.length ? await this.accounts.find({
      ownerId: { $in: owners.map((row) => new Types.ObjectId(String(row._id))) },
      platform: 'MT5', connectionStatus: 'CONNECTED', enabled: true, terminalId: { $exists: true, $ne: '' },
    }).select('platform terminalId tradingMode symbolMap symbolSuffix').lean().exec() : [];
    rows.sort((a, b) => Number(a.tradingMode !== 'PAPER_TRADING') - Number(b.tradingMode !== 'PAPER_TRADING'));
    this.account = { at: Date.now(), value: rows[0] ?? null };
    return this.account.value;
  }

  /** Candles of a symbol (canonical name), newest last with the forming one; timeframe in minutes or an MT5 code. */
  async bars(account: OwnerAccount, symbol: string, timeframe: number, maxBars: number): Promise<PriceBar[]> {
    return this.connections.priceHistory(account.platform, account.terminalId!, {
      symbol: resolveBrokerSymbol(symbol, account), timeframe: toMt5Timeframe(timeframe), maxBars,
    });
  }

  async tick(account: OwnerAccount, symbol: string): Promise<Tick> {
    const tick = await this.connections.symbolInfoTick(account.platform, account.terminalId!, resolveBrokerSymbol(symbol, account));
    return { bid: tick.bid, ask: tick.ask };
  }
}
