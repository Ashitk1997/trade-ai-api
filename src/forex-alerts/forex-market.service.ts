import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { resolveBrokerSymbol } from '../brokers/broker-symbol.util';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { barPeriodSeconds } from '../strategies/backtest-report';
import { PriceBar } from '../strategies/strategy.types';
import { User } from '../users/user.schema';
import { toMt5Timeframe } from './forex-alert-strategies';
import { Tick } from './forex-alert-rules';
import { FreeForexService } from './free-forex.service';

type OwnerAccount = Pick<BrokerAccount, 'platform' | 'terminalId' | 'symbolMap' | 'symbolSuffix'>;

const ACCOUNT_TTL_MS = 60_000;
/** MT5 must fail this long before free prices take over, and is tried again this often after that. */
const MT5_FAIL_MS = 60_000;
const FAULT_KEEP_MS = 10 * 60_000;

/** Where the alert prices come from now; OFF: no MT5 and free data is switched off. */
export type ForexFeedSource = 'MT5' | 'FREE' | 'OFF';

/**
 * Candles and prices for the forex alerts from the owner's (super_admin) connected MT5 account, a paper account
 * first, as the strategy performance page does. Customers need no MT5 account for alerts. Without that account, or
 * when it stops answering for a symbol, free data takes over until it is back.
 */
@Injectable()
export class ForexMarketService {
  private readonly logger = new Logger(ForexMarketService.name);
  private account?: { at: number; value: OwnerAccount | null };
  /** Symbol and kind of call that MT5 fails for: since when, and when it was last tried. */
  private readonly failing = new Map<string, { since: number; triedAt: number }>();

  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
    private readonly connections: MetaRpcConnectionService,
    private readonly free: FreeForexService,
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

  /** The source of a symbol's prices now, or of any symbol: FREE when at least one has moved to free data. */
  async source(symbol?: string): Promise<ForexFeedSource> {
    const now = Date.now();
    // A fault not tried again for long belongs to a symbol nobody follows any more.
    for (const [key, row] of this.failing) if (now - row.triedAt > FAULT_KEEP_MS) this.failing.delete(key);
    const moved = [...this.failing].some(([key, row]) => (!symbol || key.startsWith(`${symbol}:`)) && now - row.since >= MT5_FAIL_MS);
    if ((await this.ownerAccount()) && !(moved && this.free.enabled())) return 'MT5';
    return this.free.enabled() ? 'FREE' : 'OFF';
  }

  /** Candles of a symbol (canonical name), newest last with the forming one; timeframe in minutes or an MT5 code. */
  async bars(symbol: string, timeframe: number, maxBars: number): Promise<PriceBar[]> {
    const code = toMt5Timeframe(timeframe);
    const periodSec = barPeriodSeconds(code);
    return this.read(`${symbol}:bars`, async (account) => {
      const bars = await this.connections.priceHistory(account.platform, account.terminalId!, {
        symbol: resolveBrokerSymbol(symbol, account), timeframe: code, maxBars,
      });
      if (!bars.length) throw new Error('MT5 gave no candles.');
      if (this.free.enabled()) {
        await this.free.remember(symbol, periodSec, bars).catch((error) => this.logger.warn(`Candles not kept: ${String(error)}`));
      }
      return bars;
    }, () => this.free.bars(symbol, periodSec, maxBars));
  }

  async tick(symbol: string): Promise<Tick> {
    return this.read(`${symbol}:tick`, async (account) => {
      const tick = await this.connections.symbolInfoTick(account.platform, account.terminalId!, resolveBrokerSymbol(symbol, account));
      return { bid: tick.bid, ask: tick.ask };
    }, () => this.free.tick(symbol));
  }

  /** MT5 first. A short MT5 fault is only an error, as before; a longer one moves this symbol to free data. */
  private async read<T>(key: string, fromMt5: (account: OwnerAccount) => Promise<T>, fromFree: () => Promise<T>): Promise<T> {
    const account = await this.ownerAccount();
    if (!account) {
      if (!this.free.enabled()) throw new Error('The forex price feed is not connected yet (owner MT5 account).');
      this.failing.clear();
      return fromFree();
    }
    const fault = this.failing.get(key);
    const useFree = () => this.free.enabled() && Date.now() - this.failing.get(key)!.since >= MT5_FAIL_MS;
    if (fault && useFree() && Date.now() - fault.triedAt < MT5_FAIL_MS) return fromFree();
    try {
      const value = await fromMt5(account);
      this.failing.delete(key);
      return value;
    } catch (error) {
      this.failing.set(key, { since: fault?.since ?? Date.now(), triedAt: Date.now() });
      if (!useFree()) throw error;
      return fromFree();
    }
  }
}
