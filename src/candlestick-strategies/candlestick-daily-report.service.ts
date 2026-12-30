import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { StrategyAccessService } from '../access/strategy-access.service';
import { istToday } from '../strategies/strategy-ist-calendar.util';
import { CANDLESTICK_STRATEGY_CATALOG, candlestickStrategyMeta } from './candlestick-strategy.catalog';
import { CandlestickStrategyId } from './candlestick-strategy.types';
import { CandlestickSignalRecord } from './schemas/candlestick-signal.schema';
import { StrategyDailyReportRecord } from './schemas/strategy-daily-report.schema';
import { CandlestickTelegramAlertService } from './candlestick-telegram-alert.service';

export type StrategyDailyMetrics = {
  strategyName: string;
  reportDate: string;
  patternsDetected: number;
  confirmedSignals: number;
  entryTriggered: number;
  totalTrades: number;
  tpHit: number;
  slHit: number;
  expired: number;
  cancelled: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number | null;
  netPnl: number;
  averageRiskReward: number;
  averageSlBuffer: number;
  maxDrawdown: number;
  rrTargetSelected: number;
  swingTargetSelected: number;
};

@Injectable()
export class CandlestickDailyReportService {
  private readonly logger = new Logger(CandlestickDailyReportService.name);

  constructor(
    @InjectModel(CandlestickSignalRecord.name) private readonly signals: Model<CandlestickSignalRecord>,
    @InjectModel(StrategyDailyReportRecord.name) private readonly reports: Model<StrategyDailyReportRecord>,
    private readonly telegram: CandlestickTelegramAlertService,
    /** What the platform owner opened for each account. Tests leave it out: everything is open. */
    private readonly rules?: StrategyAccessService,
  ) {}

  async buildStrategyMetrics(
    ownerId: string,
    strategyId: CandlestickStrategyId,
    dayKey?: string,
  ): Promise<StrategyDailyMetrics> {
    const reportDate = dayKey ?? istToday();
    const dayStart = Math.floor(new Date(`${reportDate}T00:00:00+05:30`).getTime() / 1000);
    const dayEnd = dayStart + 86_400;
    const rows = await this.signals
      .find({
        ownerId: new Types.ObjectId(ownerId),
        strategyId,
        signalTime: { $gte: dayStart, $lt: dayEnd },
      })
      .lean()
      .exec();

    return this.computeMetrics(candlestickStrategyMeta(strategyId).name, reportDate, rows);
  }

  computeMetrics(
    strategyName: string,
    reportDate: string,
    rows: Array<Pick<CandlestickSignalRecord, 'status' | 'netPnlPoints' | 'actualRiskReward' | 'slBufferPips' | 'selectedTpType'>>,
  ): StrategyDailyMetrics {
    const closed = rows.filter((r) => r.status === 'TP_HIT' || r.status === 'SL_HIT');
    const wins = closed.filter((r) => (r.netPnlPoints ?? 0) > 0);
    const losses = closed.filter((r) => (r.netPnlPoints ?? 0) < 0);
    const grossWin = wins.reduce((a, r) => a + (r.netPnlPoints ?? 0), 0);
    const grossLoss = Math.abs(losses.reduce((a, r) => a + (r.netPnlPoints ?? 0), 0));
    const rrAvg =
      closed.length > 0
        ? closed.reduce((a, r) => a + (r.actualRiskReward ?? 0), 0) / closed.length
        : 0;
    const slAvg =
      rows.length > 0 ? rows.reduce((a, r) => a + r.slBufferPips, 0) / rows.length : 0;

    return {
      strategyName,
      reportDate,
      patternsDetected: rows.filter((r) => r.status === 'PATTERN_DETECTED' || r.status !== 'CANCELLED').length,
      confirmedSignals: rows.filter((r) =>
        ['CONFIRMED', 'WAITING_FOR_ENTRY', 'ENTRY_TRIGGERED', 'TP_HIT', 'SL_HIT'].includes(r.status),
      ).length,
      entryTriggered: rows.filter((r) =>
        ['ENTRY_TRIGGERED', 'TP_HIT', 'SL_HIT'].includes(r.status),
      ).length,
      totalTrades: closed.length,
      tpHit: rows.filter((r) => r.status === 'TP_HIT').length,
      slHit: rows.filter((r) => r.status === 'SL_HIT').length,
      expired: rows.filter((r) => r.status === 'EXPIRED').length,
      cancelled: rows.filter((r) => r.status === 'CANCELLED').length,
      wins: wins.length,
      losses: losses.length,
      winRate: closed.length ? wins.length / closed.length : 0,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
      netPnl: grossWin - grossLoss,
      averageRiskReward: rrAvg,
      averageSlBuffer: slAvg,
      maxDrawdown: 0,
      rrTargetSelected: rows.filter((r) => r.selectedTpType === 'RR_1_2').length,
      swingTargetSelected: rows.filter(
        (r) => r.selectedTpType === 'PREVIOUS_SWING_HIGH' || r.selectedTpType === 'PREVIOUS_SWING_LOW',
      ).length,
    };
  }

  formatIndividualReport(metrics: StrategyDailyMetrics): string {
    return [
      `${metrics.strategyName.toUpperCase()} DAILY REPORT`,
      `Report Date: ${metrics.reportDate}`,
      `Patterns Detected: ${metrics.patternsDetected}`,
      `Confirmed Signals: ${metrics.confirmedSignals}`,
      `Entry Triggered: ${metrics.entryTriggered}`,
      `Total Trades: ${metrics.totalTrades}`,
      `TP Hit: ${metrics.tpHit}`,
      `SL Hit: ${metrics.slHit}`,
      `Expired: ${metrics.expired}`,
      `Cancelled: ${metrics.cancelled}`,
      `Wins: ${metrics.wins}`,
      `Losses: ${metrics.losses}`,
      `Win Rate: ${(metrics.winRate * 100).toFixed(1)}%`,
      `Profit Factor: ${metrics.profitFactor?.toFixed(2) ?? 'N/A'}`,
      `Net P&L (pts): ${metrics.netPnl.toFixed(2)}`,
      `Avg RR: ${metrics.averageRiskReward.toFixed(2)}`,
      `Avg SL Buffer: ${metrics.averageSlBuffer.toFixed(0)} pips`,
      `RR Target Selected: ${metrics.rrTargetSelected}`,
      `Swing Target Selected: ${metrics.swingTargetSelected}`,
    ].join('\n');
  }

  async buildCombinedMetrics(ownerId: string, dayKey?: string): Promise<{ table: string; metrics: Record<string, number> }> {
    const reportDate = dayKey ?? istToday();
    const lines = ['CANDLESTICK STRATEGIES DAILY REPORT', '', '| Strategy | Signals | Trades | Wins | Losses | Win Rate |', '|---|---:|---:|---:|---:|---:|'];
    let totalSignals = 0;
    let totalTrades = 0;
    let totalWins = 0;
    let totalLosses = 0;
    for (const meta of CANDLESTICK_STRATEGY_CATALOG) {
      const m = await this.buildStrategyMetrics(ownerId, meta.id, reportDate);
      totalSignals += m.confirmedSignals;
      totalTrades += m.totalTrades;
      totalWins += m.wins;
      totalLosses += m.losses;
      lines.push(
        `| ${meta.name} | ${m.confirmedSignals} | ${m.totalTrades} | ${m.wins} | ${m.losses} | ${(m.winRate * 100).toFixed(1)}% |`,
      );
    }
    lines.push(
      '',
      'Combined Performance:',
      `Total Signals: ${totalSignals}`,
      `Total Trades: ${totalTrades}`,
      `Total Wins: ${totalWins}`,
      `Total Losses: ${totalLosses}`,
      `Combined Win Rate: ${totalTrades ? ((totalWins / totalTrades) * 100).toFixed(1) : '0'}%`,
    );
    return {
      table: lines.join('\n'),
      metrics: {
        totalSignals,
        totalTrades,
        totalWins,
        totalLosses,
      },
    };
  }

  async sendDailyReportsForOwner(ownerId: string, configs: Array<{ strategyId: CandlestickStrategyId; telegramChatId?: string }>, force = false): Promise<void> {
    if (this.rules && !(await this.rules.telegram(ownerId))) return;
    const reportDate = istToday();
    for (const cfg of configs) {
      const exists = await this.reports.findOne({ ownerId: new Types.ObjectId(ownerId), strategyId: cfg.strategyId, reportDate }).lean();
      if (exists?.delivered && !force) continue;
      const metrics = await this.buildStrategyMetrics(ownerId, cfg.strategyId, reportDate);
      const text = this.formatIndividualReport(metrics);
      const chatId = cfg.telegramChatId ?? '';
      if (chatId) {
        const token = process.env.TELEGRAM_BOT_TOKEN;
        const target = this.telegram.resolveChatId(chatId);
        if (token && target) {
          await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: target, text }),
          });
        }
      }
      await this.reports.findOneAndUpdate(
        { ownerId: new Types.ObjectId(ownerId), strategyId: cfg.strategyId, reportDate },
        { metrics, delivered: true },
        { upsert: true },
      ).exec();
    }
    this.logger.log(`Candlestick daily reports processed for owner ${ownerId} on ${reportDate}`);
  }
}