import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { istCalendarDayKey } from '../auto-trade/gold-1000-challenge.util';
import { istPeriodStart, TradeJournalService } from '../auto-trade/trade-journal.service';
import { BrokerAccount, BrokerAccountDocument } from './broker-account.schema';
import { BrokerAccountService } from './broker-account.service';
import {
  evaluateDailyProfitLock,
  normalizeAccountDailyMinProfitApproachUsd,
  normalizeAccountDailyMinProfitUsd,
  normalizeProfitLockGivebackPct,
  profitLockGateChanged,
  profitLockKeepsTrading,
  type AccountDailyMinProfitGateState,
} from './account-daily-min-profit.util';

export type AccountDailyMinProfitPnlRow = {
  accountId: string;
  istDay: string;
  realizedUsd: number;
  floatingUsd: number;
  totalPnlUsd: number;
  dailyMinProfitUsd: number;
  dailyMinProfitApproachUsd: number;
  minProfitMet: boolean;
  floorGuardActive: boolean;
  stopReason?: string;
  /** Profit lock: share of the peak that may be given back. */
  profitLockGivebackPct: number;
  peakPnlUsd: number | null;
  lockUsd: number | null;
  lockHit: boolean;
};

@Injectable()
export class AccountDailyMinProfitService {
  private readonly logger = new Logger(AccountDailyMinProfitService.name);

  constructor(
    private readonly brokers: BrokerAccountService,
    private readonly journal: TradeJournalService,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
  ) {}

  limitsFrom(
    account: Pick<
      BrokerAccount,
      'dailyMinProfitUsd' | 'dailyMinProfitApproachUsd' | 'dailyProfitLockGivebackPct' | 'dailyProfitLockKeepTrading'
    >,
  ) {
    const minProfitUsd = normalizeAccountDailyMinProfitUsd(account.dailyMinProfitUsd);
    return {
      minProfitUsd,
      givebackPct: normalizeProfitLockGivebackPct(account.dailyProfitLockGivebackPct),
      keepTrading: profitLockKeepsTrading(account.dailyProfitLockKeepTrading),
      approachBufferUsd: normalizeAccountDailyMinProfitApproachUsd(
        account.dailyMinProfitApproachUsd,
        minProfitUsd,
      ),
    };
  }

  gateForAccount(account: BrokerAccountDocument, istDay: string): AccountDailyMinProfitGateState {
    const row = account.dailyMinProfitGate;
    if (row?.istDay === istDay) {
      return {
        istDay,
        minProfitMet: Boolean(row.minProfitMet),
        peakPnlUsd: row.peakPnlUsd,
        lockUsd: row.lockUsd,
        lockHit: Boolean(row.lockHit),
        lockHitAt: row.lockHitAt,
        lockCount: row.lockCount,
        bankedUsd: row.bankedUsd,
        floorGuardActive: Boolean(row.lockHit),
        stopReason: row.stopReason,
      };
    }
    return { istDay, minProfitMet: false, floorGuardActive: false };
  }

  async accountPnlToday(ownerId: string, accountId: string): Promise<{
    realizedUsd: number;
    floatingUsd: number;
    totalPnlUsd: number;
    /** False when the broker's closed-trade history could not be read (journal fallback used). */
    brokerHistory: boolean;
    openPositions: number;
  }> {
    const dayStart = istPeriodStart('day');
    const [brokerRealized, journalRealized, open] = await Promise.all([
      this.brokers.sumClosedProfitUsdSince(ownerId, accountId, dayStart),
      this.journal.sumClosedUsd({ ownerId, accountId, closedSince: dayStart }),
      this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false }),
    ]);
    const realizedUsd = brokerRealized !== null ? brokerRealized : journalRealized;
    const mine = open.positions.filter((p) => p.accountId === accountId);
    const floatingUsd = round2(mine.reduce((sum, p) => sum + (p.profit ?? 0), 0));
    const realized = round2(realizedUsd);
    const totalPnlUsd = round2(realized + floatingUsd);
    return {
      realizedUsd: realized,
      floatingUsd,
      totalPnlUsd,
      brokerHistory: brokerRealized !== null,
      openPositions: mine.length,
    };
  }

  async snapshotOwner(ownerId: string): Promise<AccountDailyMinProfitPnlRow[]> {
    const rows = await this.accounts
      .find({ ownerId: new Types.ObjectId(ownerId), platform: 'MT5', dailyMinProfitUsd: { $gt: 0 } })
      .exec();
    const istDay = istCalendarDayKey();
    const out: AccountDailyMinProfitPnlRow[] = [];
    for (const account of rows) {
      const doc = account as BrokerAccountDocument;
      const accountId = String(doc.id);
      const limits = this.limitsFrom(doc);
      const pnl = await this.accountPnlToday(ownerId, accountId);
      const gate = this.gateForAccount(doc, istDay);
      const { brokerHistory: _history, openPositions: _open, ...money } = pnl;
      out.push({
        accountId,
        istDay,
        ...money,
        dailyMinProfitUsd: limits.minProfitUsd,
        dailyMinProfitApproachUsd: limits.approachBufferUsd,
        minProfitMet: gate.minProfitMet,
        floorGuardActive: Boolean(gate.lockHit),
        stopReason: gate.stopReason,
        profitLockGivebackPct: limits.givebackPct,
        peakPnlUsd: gate.peakPnlUsd ?? null,
        lockUsd: gate.lockUsd ?? null,
        lockHit: Boolean(gate.lockHit),
      });
    }
    return out;
  }

  async evaluateAccount(account: BrokerAccountDocument): Promise<void> {
    const limits = this.limitsFrom(account);
    if (limits.minProfitUsd <= 0) return;

    const ownerId = String(account.ownerId);
    const accountId = String(account.id);
    const istDay = istCalendarDayKey();
    const prior = this.gateForAccount(account, istDay);

    // Day locked for good (keep-trading off): no P&L needed, just keep the account flat.
    if (prior.lockHit && !limits.keepTrading) {
      await this.closeAllOpen(ownerId, accountId);
      return;
    }

    const pnl = await this.accountPnlToday(ownerId, accountId);
    // Without the broker's closed-trade history the day's P&L may be wrong; never close on a guess.
    if (!pnl.brokerHistory) return;

    const evald = evaluateDailyProfitLock({
      totalPnlUsd: pnl.totalPnlUsd,
      startUsd: limits.minProfitUsd,
      givebackPct: limits.givebackPct,
      keepTrading: limits.keepTrading,
      gate: prior,
    });

    if (profitLockGateChanged(evald.gate, prior)) {
      account.dailyMinProfitGate = { ...evald.gate };
      await account.save();
    }
    if (evald.shouldCloseAll) {
      // Keep-trading mode: this is the one close at the hit; the lock has already re-armed and orders stay open.
      this.logger.warn(
        `Profit lock hit account=${accountId.slice(-6)} P&L=${pnl.totalPnlUsd} lock=${evald.gate.lockUsd} peak=${evald.gate.peakPnlUsd}${limits.keepTrading ? ' (keep trading: re-armed)' : ''}`,
      );
      await this.closeAllOpen(ownerId, accountId);
    }
  }

  /** Close every open position on the account (winners and losers). */
  private async closeAllOpen(ownerId: string, accountId: string) {
    const open = await this.brokers.listOpenPositions(ownerId, accountId, { includeAccountSummary: false });
    const tickets = open.positions.filter((p) => p.accountId === accountId && p.ticket > 0).map((p) => p.ticket);
    for (const ticket of tickets) {
      try {
        await this.brokers.closePosition(ownerId, accountId, { ticket, volume: 0, slippage: 30 });
        this.logger.warn(`Profit lock: closed ticket ${ticket} account=${accountId.slice(-6)}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Profit lock close failed ticket=${ticket}: ${msg.slice(0, 120)}`);
      }
    }
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}