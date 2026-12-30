import { DailyReport, dayTitle, reportPng, ReportRow, ReportWords } from '../alerts/alert-report';
import { strategyCode } from '../strategy/strategy.registry';
import type { IndiaFusionTrade } from './fusion.schema';

const RESULT: Record<string, string> = { TARGET: 'TP2', STOP_LOSS: 'SL', BREAKEVEN: 'SL at entry', SQUARE_OFF: '3:15 exit', REVERSED: 'Reversed' };
const WORDS: ReportWords = {
  heading: 'INDIA FUSION AI',
  title: 'Daily Paper Trades Report',
  moneyNote: 'Paper trades, no orders. P&L for 1 lot, after estimated charges',
};

const tenth = (value: number) => Math.round(value * 10) / 10;
const istTime = (at: number) => new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true,
}).format(new Date(at * 1000)).toUpperCase();

/** One day's closed Fusion paper trades in the form of the India alerts report. P&L is net, as in the exit messages. */
export function buildFusionReport(day: string, trades: IndiaFusionTrade[]): DailyReport {
  const rows = trades.map((trade): ReportRow => {
    const exit = trade.premiumExit ?? trade.premiumEntry;
    const high = Math.max(trade.premiumHigh ?? 0, exit, trade.premiumEntry);
    return {
      time: istTime(trade.entryAt),
      code: `#${strategyCode('FUSION_AI')}`,
      contract: `${trade.underlying} ${trade.strike} ${trade.optionType}`,
      entry: tenth(trade.premiumEntry),
      exit: tenth(exit),
      result: `${RESULT[trade.exitReason ?? ''] ?? trade.exitReason ?? ''}${trade.target1Done && trade.exitReason !== 'TARGET' && trade.exitReason !== 'BREAKEVEN' ? ' (TP1 ✓)' : ''}`,
      points: tenth(trade.points ?? 0),
      lotSize: trade.lotSize,
      rupees: Math.round(trade.netPnl ?? 0),
      high: tenth(high),
      highPoints: tenth(high - trade.premiumEntry),
      highRupees: Math.round((high - trade.premiumEntry) * trade.lotSize - (trade.charges ?? 0)),
    };
  });
  const sum = (value: (row: ReportRow) => number | undefined) => tenth(rows.reduce((total, row) => total + (value(row) ?? 0), 0));
  return {
    day,
    rows,
    cancelled: 0,
    trades: rows.length,
    wins: rows.filter((row) => row.rupees! > 0).length,
    points: sum((row) => row.points),
    rupees: sum((row) => row.rupees),
    highRupees: rows.length ? sum((row) => row.highRupees) : undefined,
    unpriced: 0,
  };
}

export const fusionReportPng = (day: string, trades: IndiaFusionTrade[]): Promise<Buffer> =>
  reportPng(buildFusionReport(day, trades), '', WORDS);

/** Short HTML caption under the picture. */
export function fusionReportCaption(day: string, trades: IndiaFusionTrade[]): string {
  const { rupees, trades: count, wins } = buildFusionReport(day, trades);
  const money = `${rupees < 0 ? '−' : '+'}₹${Math.abs(rupees).toLocaleString('en-IN')}`;
  return `🤖 <b>India Fusion AI · Daily report</b> · ${dayTitle(day)}\n${count} ${count === 1 ? 'trade' : 'trades'} · ${wins} won · <b>${money}</b> (1 lot, paper)`;
}
