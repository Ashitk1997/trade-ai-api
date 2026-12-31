import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { BrokerAccountService } from '../../brokers/broker-account.service';
import { StoredPosition } from '../../positions/schemas/position.schema';
import { MarketDataService } from '../market-data/market-data.service';
import { SettingsService } from '../settings/settings.service';
import {
  AlertFilter,
  alertFilterQuery,
  alertResult,
  inQuietHours,
  PnlRow,
  QUIET_HOURS_IST,
  RESULT_MAX_MS,
  ResultBar,
  summarizePnl,
} from './alert-result.util';
import { fusionMessageId } from './fusion-mt5.util';
import { AlertEvent } from './schemas/alert-event.schema';

const BATCH = 500;
/** Closed trades are looked up in the account's MT5 history at most this often. */
const SETTLE_EVERY_MS = 5 * 60_000;

export type FusionMt5Trade = {
  alertId: string;
  ticket: number;
  accountLogin?: string;
  side: string;
  volume: number;
  usd: number;
  open: boolean;
  /** From the account's MT5 history; false = last value seen before the trade closed. */
  settled: boolean;
};

@Injectable()
export class AlertPerformanceService {
  private readonly logger = new Logger(AlertPerformanceService.name);
  private refreshing?: Promise<number>;
  private readonly settledAt = new Map<string, number>();

  constructor(
    @InjectModel(AlertEvent.name) private readonly alerts: Model<AlertEvent>,
    @InjectModel(StoredPosition.name) private readonly positions: Model<StoredPosition>,
    private readonly market: MarketDataService,
    private readonly settings: SettingsService,
    private readonly brokers: BrokerAccountService,
  ) {}

  /** Results of alerts that have none yet or still run. One run at a time; a second call joins it. */
  refreshResults(): Promise<number> {
    this.refreshing ??= this.runRefresh().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  private async runRefresh(now = Date.now()): Promise<number> {
    const rows = await this.alerts
      .find({ decision: { $in: ['BUY', 'SELL'] }, $or: [{ result: null }, { 'result.open': true }] })
      .select('symbol decision createdAt signalAt entry sl tp1 tp2 tp3 signalEntry signalSl signalTp1 signalTp2 signalTp3 slTrail result')
      .sort({ createdAt: -1 })
      .limit(BATCH)
      .lean();

    const bySymbol = new Map<string, typeof rows>();
    for (const row of rows) bySymbol.set(row.symbol, [...(bySymbol.get(row.symbol) ?? []), row]);

    let updated = 0;
    for (const [symbol, list] of bySymbol) {
      const times = list.map((row) => new Date(row.signalAt ?? row.createdAt!).getTime());
      const bars: ResultBar[] = await this.market.barsBetween(
        symbol,
        '5m',
        new Date(Math.min(...times)),
        new Date(Math.min(now, Math.max(...times) + RESULT_MAX_MS)),
      );
      const operations = list.flatMap((row, i) => {
        const entry = row.signalEntry ?? row.entry;
        const sl = row.signalSl ?? row.sl;
        const result = entry == null || sl == null
          ? ({ status: 'NO_DATA', open: false } as const)
          : alertResult({
              symbol,
              side: row.decision,
              signalAt: new Date(times[i]),
              entry,
              sl,
              tps: [row.signalTp1 ?? row.tp1, row.signalTp2 ?? row.tp2, row.signalTp3 ?? row.tp3],
              slTrail: row.slTrail,
            }, bars, now);
        if (row.result && row.result.status === result.status && row.result.open === result.open) return [];
        return [{ updateOne: { filter: { _id: row._id }, update: { $set: { result } }, timestamps: false } }];
      });
      if (!operations.length) continue;
      await this.alerts.bulkWrite(operations, { ordered: false });
      updated += operations.length;
    }
    return updated;
  }

  /** P&L and win rate of the chosen alerts, and of the real MT5 trades that came from them. */
  async performance(ownerId: string, filter: AlertFilter) {
    void this.refreshResults().catch((e) => this.logger.warn(`Alert results skipped: ${(e as Error).message}`));

    const { visible } = await this.settings.symbolView(ownerId);
    const symbols = ((await this.alerts.distinct('symbol', { ownerId })) as string[]).filter(visible);
    const alerts = await this.alerts
      .find({ ownerId, decision: { $in: ['BUY', 'SELL'] }, symbol: { $in: symbols }, ...alertFilterQuery(filter) })
      .select('createdAt signalAt result mt5TradeExecutions.tradeTicket')
      .sort({ createdAt: 1 })
      .lean();

    const signalTime = new Map(alerts.map((row) => [String(row._id), new Date(row.signalAt ?? row.createdAt!)]));
    const counts = { TP1: 0, TP2: 0, TP3: 0, SL: 0, LIVE: 0, NO_DATA: 0 };
    const alertRows: PnlRow[] = [];
    for (const row of alerts) {
      counts[row.result?.status ?? 'LIVE'] += 1;
      if (row.result?.usd != null) alertRows.push({ at: signalTime.get(String(row._id))!, usd: row.result.usd });
    }

    const trades = await this.tradesOf(ownerId, alerts);
    const mt5Rows = trades.filter((t) => !t.open).map((t) => ({ at: signalTime.get(t.alertId)!, usd: t.usd }));
    const running = trades.filter((t) => t.open);
    const calm = (rows: PnlRow[]) => {
      const { daily: _daily, ...summary } = summarizePnl(rows.filter((row) => !inQuietHours(row.at)));
      return summary;
    };

    return {
      mt5: {
        ...summarizePnl(mt5Rows),
        openTrades: running.length,
        openUsd: Math.round(running.reduce((sum, t) => sum + t.usd, 0) * 100) / 100,
        unsettled: trades.filter((t) => !t.open && !t.settled).length,
      },
      alerts: { ...summarizePnl(alertRows), counts },
      withoutQuietHours: { ...QUIET_HOURS_IST, mt5: calm(mt5Rows), alerts: calm(alertRows) },
      trades,
    };
  }

  /** The alerts' own trades and the re-entries after them: by ticket, and by the alert's number in the order comment. */
  private async tradesOf(
    ownerId: string,
    alerts: { _id: unknown; mt5TradeExecutions?: { tradeTicket: number }[] }[],
  ): Promise<FusionMt5Trade[]> {
    const byTicket = new Map<number, string>();
    const byComment = new Map<string, string>();
    for (const row of alerts) {
      const executions = (row.mt5TradeExecutions ?? []).filter((e) => e.tradeTicket > 0);
      if (!executions.length) continue;
      const id = String(row._id);
      for (const e of executions) byTicket.set(e.tradeTicket, id);
      const number = fusionMessageId(id);
      byComment.set(`TG-${number}`, id);
      byComment.set(`TG-re${number}`, id);
    }
    if (!byTicket.size) return [];

    const rows = await this.positions
      .find({
        ownerId: new Types.ObjectId(ownerId),
        $or: [{ ticket: { $in: [...byTicket.keys()] } }, { comment: { $in: [...byComment.keys()] } }],
      })
      .select('accountId accountLogin ticket side volume profit swap commission comment status settledProfit')
      .lean();
    const waiting = new Set(rows.filter((r) => r.status === 'CLOSED' && r.settledProfit == null).map((r) => String(r.accountId)));
    for (const accountId of waiting) {
      void this.settle(ownerId, accountId).catch((e) => this.logger.warn(`Closed Fusion trades not settled: ${(e as Error).message}`));
    }

    return rows.flatMap((row) => {
      const alertId = byTicket.get(row.ticket) ?? byComment.get(row.comment ?? '');
      if (!alertId) return [];
      const costs = (row.swap ?? 0) + (row.commission ?? 0);
      return [{
        alertId,
        ticket: row.ticket,
        accountLogin: row.accountLogin,
        side: row.side,
        volume: row.volume,
        usd: Math.round(((row.settledProfit ?? row.profit ?? 0) + costs) * 100) / 100,
        open: row.status === 'OPEN',
        settled: row.settledProfit != null,
      }];
    });
  }

  /** The stored profit is the last one seen while the trade was open; the MT5 history has the amount it closed with. */
  private async settle(ownerId: string, accountId: string): Promise<void> {
    if (Date.now() - (this.settledAt.get(accountId) ?? 0) < SETTLE_EVERY_MS) return;
    this.settledAt.set(accountId, Date.now());
    const profits = await this.brokers.closedTradeProfits(ownerId, accountId);
    if (!profits.size) return;
    await this.positions.bulkWrite(
      [...profits].map(([ticket, settledProfit]) => ({
        updateOne: {
          filter: { accountId: new Types.ObjectId(accountId), ticket, status: 'CLOSED' as const },
          update: { $set: { settledProfit } },
        },
      })),
      { ordered: false },
    );
  }
}
