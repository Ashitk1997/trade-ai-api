import {
  BacktestFileModel, FileGroup, FileRow, inr, istDay, istHm, periodLabel, pointsText, slug,
} from '../backtest/backtest-file';
import type { FusionBacktestGroup, FusionBacktestMonth, FusionBacktestSummary, FusionBacktestTrade } from './fusion-backtest';
import type { IndiaFusionBacktest } from './fusion.schema';

export const FUSION_EXIT_LABEL: Record<string, string> = { TARGET: 'TP2', STOP_LOSS: 'Stop loss', BREAKEVEN: 'SL at entry', SQUARE_OFF: '3:15 close', REVERSED: 'Reversed' };

export const fusionExitText = (trade: Pick<FusionBacktestTrade, 'exitReason' | 'target1At'>) => {
  const label = FUSION_EXIT_LABEL[trade.exitReason] ?? trade.exitReason;
  return trade.target1At === undefined ? label : `TP1 ✓ · ${label}`;
};

const rs = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 1 })}`;
const signedR = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value)}R`;

/** An India Fusion AI backtest as a downloadable report. */
export function fusionBacktestModel(run: IndiaFusionBacktest, trades: FusionBacktestTrade[], now = new Date()): BacktestFileModel {
  const s = run.summary as FusionBacktestSummary | undefined;
  const byIndex = (run.byIndex ?? []) as FusionBacktestGroup[];
  const byHour = (run.byHour ?? []) as FusionBacktestGroup[];
  const months = (run.months ?? []) as FusionBacktestMonth[];
  const money = (value: number) => `≈ ${inr(value)}`;
  const sorted = [...trades].sort((a, b) => a.entryAt - b.entryAt);
  const best = sorted.reduce<FusionBacktestTrade | undefined>((top, trade) => (!top || trade.netPnl > top.netPnl ? trade : top), undefined);
  const worst = sorted.reduce<FusionBacktestTrade | undefined>((low, trade) => (!low || trade.netPnl < low.netPnl ? trade : low), undefined);
  const lots = Object.entries(run.lotSizes ?? {}).map(([index, size]) => `${index} ${size}`).join(', ');
  const useIndex = run.underlyings.length > 1;
  const groupRows: FileGroup[] = (useIndex ? byIndex : byHour).map((group) => ({
    name: useIndex ? `${group.name} · avg ${signedR(group.stats.avgR)}` : `Alerts ${group.name} · avg ${signedR(group.stats.avgR)}`,
    trades: group.stats.trades, winRate: group.stats.winRate, value: group.stats.netPnl,
  }));
  if (useIndex) groupRows.sort((a, b) => b.value - a.value);

  const rows: FileRow[] = sorted.map((trade) => ({
    day: trade.tradingDay,
    value: trade.netPnl,
    cells: [
      { text: istHm(trade.entryAt), sub: `out ${istHm(trade.exitAt)}` },
      { text: `${trade.underlying} ${trade.strike} ${trade.optionType}`, sub: `BUY ${trade.optionType} · score ${trade.score > 0 ? '+' : ''}${trade.score}${trade.expiryDay ? ' · expiry' : ''}` },
      { text: `${trade.spotEntry} → ${trade.spotExit}`, sub: `SL ${trade.spotStop} · TP1 ${trade.spotTarget1} · TP2 ${trade.spotTarget2}` },
      { text: `≈ ${rs(trade.premiumEntry)} → ${rs(trade.premiumExit)}`, sub: `High ${rs(trade.premiumHigh)}`, subTone: 'gold' },
      { text: fusionExitText(trade), sub: `${pointsText(trade.spotPoints)} · ${signedR(trade.r)}`, subTone: trade.r },
      { text: `${trade.points > 0 ? '+' : ''}${trade.points}`, tone: trade.points },
      { text: money(trade.netPnl), tone: trade.netPnl },
    ],
  }));

  const head = [
    'Date', 'Alert (IST)', 'Exit (IST)', 'Index', 'Call', 'Strike', 'Expiry', 'Expiry day', 'Score', 'Index entry', 'SL', 'TP1', 'TP2',
    'Risk (pts)', 'TP1 hit (IST)', 'Index exit', 'Exit', 'Index points', 'R', 'Lot size', 'Premium in (calc.)', 'Premium out (calc.)',
    'High premium (calc.)', 'Option points', 'P&L', 'Charges', 'Net P&L',
  ];
  const csvRows: unknown[][] = sorted.map((trade) => [
    trade.tradingDay, istHm(trade.entryAt), istHm(trade.exitAt), trade.underlying, `BUY ${trade.optionType}`, trade.strike, trade.expiry,
    trade.expiryDay ? 'yes' : '', trade.score, trade.spotEntry, trade.spotStop, trade.spotTarget1, trade.spotTarget2, trade.risk,
    trade.target1At === undefined ? '' : istHm(trade.target1At), trade.spotExit, FUSION_EXIT_LABEL[trade.exitReason] ?? trade.exitReason,
    trade.spotPoints, trade.r, trade.lotSize, trade.premiumEntry, trade.premiumExit, trade.premiumHigh, trade.points, trade.pnl, trade.charges,
    trade.netPnl,
  ]);
  if (s) {
    csvRows.push([], ['TOTAL', '', '', run.underlyings.join(' '), `${s.trades} trades`, `Win rate ${s.winRate}%`, '', '', '', '', '', '', '', '', '', '',
      `PF ${s.profitFactor ?? '—'}`, '', `avg ${s.avgR}`, '', '', '', '', s.points, s.pnl, s.charges, s.netPnl]);
  }

  return {
    kicker: 'TRADEAI PRO  ·  INDIA FUSION AI BACKTEST',
    title: `India Fusion AI · ${run.underlyings.join(', ')}`,
    period: periodLabel(run.from, run.to),
    filters: `Alerts 09:30 to ${run.alertUntil} · 1 lot each (${lots || '—'})${run.slTrail ? ' · SL trail on' : ''}`,
    unit: 'RUPEES',
    estimated: true,
    hero: {
      label: 'ESTIMATED NET P&L',
      value: s?.netPnl ?? 0,
      sub: s ? `${s.trades} trades · avg ${signedR(s.avgR)} a trade · ${s.targets} TP2 · ${s.stops} stop losses` : 'No trade',
    },
    winRate: s?.winRate ?? 0,
    tiles: s ? [
      { label: 'TRADES', value: String(s.trades), sub: '1 lot each' },
      { label: 'WINS / LOSSES', value: `${s.wins} / ${s.trades - s.wins}` },
      { label: 'PROFIT FACTOR', value: s.profitFactor === null ? (s.trades ? '∞' : '—') : String(s.profitFactor), tone: s.profitFactor === null ? 1 : s.profitFactor - 1 },
      { label: 'AVG R A TRADE', value: signedR(s.avgR), sub: 'index move ÷ risk', tone: s.avgR },
      { label: 'MAX DRAWDOWN', value: s.maxDrawdown ? money(-s.maxDrawdown) : '—', tone: s.maxDrawdown ? -1 : 0 },
      { label: 'BEST TRADE', value: best ? money(best.netPnl) : '—', sub: best ? `${best.underlying} ${best.strike} ${best.optionType} · ${istDay(best.entryAt).slice(5)}` : '', tone: 1 },
      { label: 'WORST TRADE', value: worst ? money(worst.netPnl) : '—', sub: worst ? `${worst.underlying} ${worst.strike} ${worst.optionType} · ${istDay(worst.entryAt).slice(5)}` : '', tone: -1 },
      { label: 'TP1 HIT', value: String(s.target1Hits), tone: 'gold' },
      { label: 'TP2 HIT', value: String(s.targets), tone: 1 },
      { label: 'STOP LOSS HIT', value: String(s.stops), tone: -1 },
      { label: 'REVERSED · 3:15', value: `${s.reversed} · ${s.squareOff}` },
      { label: 'CHARGES', value: inr(-s.charges), sub: 'brokerage, taxes, fees', tone: -1 },
    ] : [],
    months: months.map((row) => ({ month: row.month, value: row.netPnl })),
    groups: { title: useIndex ? 'BY INDEX' : 'BY ALERT HOUR', rows: groupRows },
    columns: [
      { label: 'TIME', width: 85 },
      { label: 'CALL', width: 200 },
      { label: 'INDEX IN → OUT', width: 235 },
      { label: 'PREMIUM ≈', width: 185 },
      { label: 'EXIT', width: 185 },
      { label: 'OPT PTS', width: 90, align: 'end' },
      { label: '≈ NET', width: 120, align: 'end' },
    ],
    rows,
    notes: [
      'The live agent’s rules replayed every 5 minutes on past one-minute candles: a new BUY CE / BUY PE from 09:30, at most every 15 minutes per index, one paper trade per index (the opposite call closes it first), stop loss before TP2 in the same minute, 15:15 closes everything.',
      'Only the technical part (candles, 60% of the live score) can be backtested: past option chains and news are not available, so live calls can differ.',
      'Option prices are calculated from the index, India VIX and the days to expiry (≈); today’s lot sizes and charges. Expect the real result to be lower. Slippage is not included.',
    ],
    csv: { head, rows: csvRows },
    filename: `india-fusion-backtest-${slug(run.underlyings.join('-'))}-${run.from}_to_${run.to}`,
    generatedAt: now,
  };
}
