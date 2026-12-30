import { EXIT_LABEL } from '../engine/position-report';
import { findStrategy } from '../strategy/strategy.registry';
import { StrategyOptions } from '../strategy/strategy.types';
import type { Backtest, BacktestItem } from './backtest.schema';
import {
  BacktestFileModel, FileGroup, FileRow, FileTile, inr, istDay, istHm, periodLabel, pointsText, slug,
} from './backtest-file';
import type { BacktestTrade } from './report';

const round2 = (value: number) => Math.round(value * 100) / 100;

/** The settings that differ from the strategy's own rules, in words (the max SL always, when it was saved); '' when there are none. The first two are of older backtests. */
export const changedOptions = (item: StrategyOptions & { rangeFilter?: boolean; strictLagging?: boolean }) => [
  item.rangeFilter === false ? 'consolidation filter off' : '',
  item.strictLagging === false ? 'strict Chikou off' : '',
  item.tradeSide && item.tradeSide !== 'BOTH' ? `${item.tradeSide} only` : '',
  item.maxStopPercent === undefined ? '' : item.maxStopPercent ? `max SL ${item.maxStopPercent}% of the index` : 'no max SL',
  item.maxTradesPerDay ? `at most ${item.maxTradesPerDay} trades a day` : '',
  item.enablePullback === false ? 'Pullback off' : '',
  item.enableBreakaway === false ? 'Breakaway off' : '',
  item.enableIfvg === false ? 'IFVG off' : '',
  item.stopPoints ? `SL ${item.stopPoints} pts` : '',
  item.targetR ? `target 1:${item.targetR}` : '',
  item.slTrail ? 'SL trail on' : '',
].filter(Boolean).join(', ');
export const itemTitle = (item: BacktestItem) =>
  `${findStrategy(item.strategyId)?.name ?? item.strategyId} · ${item.underlying} ${item.timeframe}m${item.trailDistanceR === undefined ? '' : ' · trail'}`;

/** How a backtest trade ended, as the page shows it. */
export function backtestExitText(trade: Pick<BacktestTrade, 'exitReason' | 'target1At'>): string {
  const label = EXIT_LABEL[trade.exitReason] ?? trade.exitReason;
  if (trade.target1At === undefined) return label;
  return `TP1, then ${trade.exitReason === 'TARGET' ? 'TP2' : label.toLowerCase()}`;
}

type Row = BacktestTrade & { item: BacktestItem };

/** The India backtest run (all its items and trades) as a downloadable report. */
export function indiaBacktestModel(run: Backtest & { _id?: unknown }, items: BacktestItem[], trades: BacktestTrade[][], now = new Date()): BacktestFileModel {
  const points = run.unit === 'POINTS';
  const rows: Row[] = trades.flatMap((list, i) => list.map((trade) => ({ ...trade, item: items[i] }))).sort((a, b) => a.entryAt - b.entryAt);
  // Calculated rupees when every trade has one; else index points.
  const estimated = points && rows.length > 0 && rows.every((row) => row.estimate !== undefined);
  const unit = points && !estimated ? 'POINTS' : 'RUPEES';
  const valueOf = (row: BacktestTrade): number | undefined => (points ? (estimated ? row.estimate : row.points) : row.net);
  const priced = rows.filter((row) => valueOf(row) !== undefined);
  const values = priced.map((row) => valueOf(row)!);
  const total = round2(values.reduce((sum, value) => sum + value, 0));
  const wins = values.filter((value) => value > 0).length;
  const won = values.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const lost = -values.filter((value) => value < 0).reduce((sum, value) => sum + value, 0);
  let peak = 0;
  let running = 0;
  let drawdown = 0;
  for (const row of [...priced].sort((a, b) => a.exitAt - b.exitAt)) {
    running += valueOf(row)!;
    peak = Math.max(peak, running);
    drawdown = Math.max(drawdown, peak - running);
  }
  const money = (value: number) => (unit === 'POINTS' ? pointsText(value) : `${estimated ? '≈ ' : ''}${inr(value)}`);
  const winRate = priced.length ? Math.round((wins / priced.length) * 1000) / 10 : 0;
  const best = priced.reduce<Row | undefined>((top, row) => (!top || valueOf(row)! > valueOf(top)! ? row : top), undefined);
  const worst = priced.reduce<Row | undefined>((low, row) => (!low || valueOf(row)! < valueOf(low)! ? row : low), undefined);
  const count = (reason: string) => priced.filter((row) => row.exitReason === reason).length;
  const charges = round2(priced.reduce((sum, row) => sum + (row.charges ?? 0), 0));
  const setups = items.reduce((sum, item) => sum + (item.summary?.setups ?? 0), 0);
  const noData = rows.length - priced.length;

  const tiles: FileTile[] = [
    { label: 'TRADES', value: String(priced.length), sub: `${setups} setups found${noData ? ` · ${noData} no data` : ''}` },
    { label: 'WINS / LOSSES', value: `${wins} / ${priced.length - wins}` },
    { label: 'PROFIT FACTOR', value: lost > 0 ? String(round2(won / lost)) : priced.length ? '∞' : '—', tone: lost > 0 ? won / lost - 1 : 1 },
    { label: 'MAX DRAWDOWN', value: drawdown ? money(-drawdown) : '—', tone: drawdown ? -1 : 0 },
    { label: 'AVG PER TRADE', value: priced.length ? money(total / priced.length) : '—', tone: total },
    { label: 'BEST TRADE', value: best ? money(valueOf(best)!) : '—', sub: best ? `${best.item.underlying} ${best.strike} ${best.optionType} · ${istDay(best.entryAt).slice(5)}` : '', tone: 1 },
    { label: 'WORST TRADE', value: worst ? money(valueOf(worst)!) : '—', sub: worst ? `${worst.item.underlying} ${worst.strike} ${worst.optionType} · ${istDay(worst.entryAt).slice(5)}` : '', tone: -1 },
    { label: 'TP1 HIT', value: String(priced.filter((row) => row.target1At !== undefined).length), tone: 'gold' },
    { label: 'TARGET HIT', value: String(count('TARGET')), tone: 1 },
    { label: 'STOP LOSS HIT', value: String(count('STOP_LOSS')), tone: -1 },
    { label: 'CLOSED AT 3:15', value: String(count('SQUARE_OFF')) },
    unit === 'POINTS' || estimated
      ? { label: 'INDEX POINTS', value: pointsText(round2(priced.reduce((sum, row) => sum + row.points, 0))), sub: 'all indices added', tone: 'gold' }
      : { label: 'CHARGES', value: inr(-charges), sub: 'brokerage, taxes, fees', tone: -1 },
  ];

  const grouped = new Map<string, Row[]>();
  const key = items.length > 1 ? (row: Row) => itemTitle(row.item) : (row: Row) => backtestExitText(row);
  for (const row of priced) grouped.set(key(row), [...(grouped.get(key(row)) ?? []), row]);
  const groupRows: FileGroup[] = [...grouped.entries()].map(([name, list]) => {
    const value = round2(list.reduce((sum, row) => sum + valueOf(row)!, 0));
    const listWins = list.filter((row) => valueOf(row)! > 0).length;
    return { name, trades: list.length, winRate: Math.round((listWins / list.length) * 1000) / 10, value };
  }).sort((a, b) => b.value - a.value);

  const months = new Map<string, number>();
  for (const row of priced) {
    const month = istDay(row.exitAt).slice(0, 7);
    months.set(month, round2((months.get(month) ?? 0) + valueOf(row)!));
  }

  const fileRows: FileRow[] = rows.map((row) => {
    const value = valueOf(row);
    const premium = row.entryPrice === undefined ? '—'
      : `${points ? '≈ ' : ''}₹${row.entryPrice} → ${row.target1Price === undefined ? '' : `₹${row.target1Price} / `}₹${row.exitPrice}`;
    return {
      day: istDay(row.entryAt),
      value: value ?? 0,
      cells: [
        { text: istHm(row.entryAt), sub: `out ${istHm(row.exitAt)}` },
        { text: `${row.item.underlying} ${row.strike} ${row.optionType}`, sub: itemTitle(row.item) },
        { text: `${row.spotAtEntry} → ${row.spotAtExit}`, sub: `SL ${row.spotStop}${row.spotTarget1 === undefined ? '' : ` · TP1 ${row.spotTarget1}`}${row.spotTarget === undefined ? '' : ` · TP ${row.spotTarget}`}` },
        { text: premium, sub: row.quantity ? `qty ${row.quantity}` : '' },
        { text: backtestExitText(row) },
        { text: pointsText(row.points), tone: row.points },
        { text: value === undefined ? 'No data' : money(value), tone: value ?? 0 },
      ],
    };
  });

  const changed = [...new Set(items.map(changedOptions).filter(Boolean))];
  const names = [...new Set(items.map((item) => findStrategy(item.strategyId)?.name ?? item.strategyId))];
  const indices = [...new Set(items.map((item) => item.underlying))];
  const title = items.length === 1 ? itemTitle(items[0]) : `${names.length} ${names.length === 1 ? 'strategy' : 'strategies'} · ${indices.join(', ')}`;
  const heroLabel = unit === 'POINTS' ? 'INDEX POINTS' : estimated ? 'ESTIMATED NET P&L' : 'NET P&L';
  const notes = [
    'Same rules as live paper trading, checked minute by minute: if the stop loss and the target fall in the same minute, the stop loss counts. Slippage is not included.',
    points
      ? 'No real option prices were available: premiums marked ≈ are calculated from the index, India VIX and the days to expiry. Expect the real result to be lower.'
      : 'Real option prices from the broker. Every trade uses today’s lot size and charges (brokerage ₹20 per order, STT, exchange fees, GST, stamp duty).',
    ...(rows.some((row) => row.spotTarget1 !== undefined) ? ['Half is sold at TP1 and the stop loss then moves to the entry; points are the average of both parts. Only whole lots are sold: 1 lot is held and only its stop loss moves.'] : []),
    ...(rows.some((row) => (row.parts?.length ?? 0) > 1 && !row.parts!.some((part) => part.reason === 'TARGET_1')) ? ['Ichimoku Cloud exited by lots: 1 lot at the conversion line, 2 lots one by one, 3 or more in thirds, each at the next line that breaks; its exit price and points are averages.'] : []),
    ...(changed.length ? [`Ichimoku Cloud settings: ${changed.join(' · ')}.`] : []),
  ];

  const head = [
    'Date', 'Entry (IST)', 'Exit (IST)', 'Strategy', 'Index', 'Timeframe (min)', 'Option', 'Side', 'Index entry', 'Index exit', 'SL', 'TP1', 'Target',
    'Previous day high', 'Previous day low', 'Exit', 'Index points', 'Quantity', points ? 'Premium in (calc.)' : 'Premium in', 'TP1 premium',
    points ? 'Premium out (calc.)' : 'Premium out', 'Charges', points ? 'Estimated P&L' : 'Net P&L',
  ];
  const csvRows: unknown[][] = rows.map((row) => [
    istDay(row.entryAt), istHm(row.entryAt), istHm(row.exitAt), findStrategy(row.item.strategyId)?.name ?? row.item.strategyId, row.item.underlying,
    row.item.timeframe, `${row.strike} ${row.optionType}`, row.side, row.spotAtEntry, row.spotAtExit, row.spotStop, row.spotTarget1, row.spotTarget,
    row.previousHigh, row.previousLow, backtestExitText(row), row.points, row.quantity, row.entryPrice, row.target1Price, row.exitPrice, row.charges,
    points ? row.estimate : row.net ?? 'No data',
  ]);
  csvRows.push([], ['TOTAL', '', '', `${priced.length} trades`, `Win rate ${winRate}%`, '', '', '', '', '', '', '', '', '', '', '',
    round2(priced.reduce((sum, row) => sum + row.points, 0)), '', '', '', '', charges || '', unit === 'POINTS' ? '' : total]);

  return {
    kicker: 'TRADEAI PRO  ·  INDIA BACKTEST',
    title,
    period: periodLabel(run.from, run.to),
    filters: `${run.lots} ${run.lots === 1 ? 'lot' : 'lots'} · ${items.length} ${items.length === 1 ? 'test' : 'tests'} · ${indices.join(', ')}`,
    unit,
    estimated,
    hero: { label: heroLabel, value: total, sub: `${priced.length} trades · ${wins} won · ${count('STOP_LOSS')} stop losses${charges && !points ? ` · charges ${inr(-charges)}` : ''}` },
    winRate,
    tiles,
    months: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, value]) => ({ month, value })),
    groups: { title: items.length > 1 ? 'BY STRATEGY AND INDEX' : 'BY EXIT', rows: groupRows },
    columns: [
      { label: 'TIME', width: 100 },
      { label: 'TRADE', width: 270 },
      { label: 'INDEX IN → OUT', width: 220 },
      { label: 'PREMIUM IN → OUT', width: 200 },
      { label: 'EXIT', width: 150 },
      { label: 'POINTS', width: 90, align: 'end' },
      { label: points ? '≈ P&L' : 'NET', width: 110, align: 'end' },
    ],
    rows: fileRows,
    notes,
    csv: { head, rows: csvRows },
    filename: `india-backtest-${slug(items.length === 1 ? `${items[0].strategyId}-${items[0].underlying}` : indices.join('-'))}-${run.from}_to_${run.to}`,
    generatedAt: now,
  };
}
