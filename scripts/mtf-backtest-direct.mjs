import mongoose from 'mongoose';
import { config as loadEnv } from 'dotenv';
import { fileURLToPath } from 'url';
import path from 'path';

const root = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.join(root, '..', '.env') });

const {
  buildBacktestReport,
  resolveBacktestRunPreset,
  backtestPriceHistoryQuery,
} = await import('../dist/strategies/backtest-report.js');
const { loadMtfTrendBarSet } = await import('../dist/strategies/mtf-trend-following.strategy.js');
const { mergeStrategyParams } = await import('../dist/strategies/strategy-catalog.js');
const { MT5Adapter } = await import('../dist/brokers/metarpc-adapter.js');
const { MetaRpcHttpClient } = await import('../dist/brokers/metarpc-http.client.js');

function istDate(d) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
}

function monthKey(unixSec) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(
    new Date(unixSec * 1000),
  );
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');
  await mongoose.connect(uri);
  const account = await mongoose.connection.db.collection('brokerAccounts').findOne({
    platform: 'MT5',
    connectionStatus: 'CONNECTED',
    terminalId: { $exists: true, $ne: null },
  });
  if (!account?.terminalId) {
    const anyMt5 = await mongoose.connection.db.collection('brokerAccounts').findOne({ platform: 'MT5' });
    if (!anyMt5?.terminalId) {
      throw new Error('No MT5 broker account with terminalId found in MongoDB.');
    }
    console.warn(`Using MT5 account status=${anyMt5.status}`);
    account.terminalId = anyMt5.terminalId;
  }

  const gate = { run: async (_id, fn) => fn() };
  const client = new MetaRpcHttpClient(
    { get: (key) => (key === 'META_RPC_API_KEY' ? process.env.META_RPC_API_KEY : undefined) },
    gate,
    gate,
  );
  const mt5 = new MT5Adapter(client);
  const terminalId = account.terminalId;
  const symbol = 'XAUUSD';

  const to = new Date();
  const from = new Date(to);
  from.setMonth(from.getMonth() - 3);
  const fromDate = istDate(from);
  const toDate = istDate(to);
  const fromSec = Math.floor(new Date(`${fromDate}T00:00:00+05:30`).getTime() / 1000);
  const toSec = Math.floor(new Date(`${toDate}T23:59:59+05:30`).getTime() / 1000);

  const MTF_M5_CAP = 20_000;
  const m5Query = backtestPriceHistoryQuery(fromSec, toSec, 5, undefined, MTF_M5_CAP);
  const m5Max = Math.min(m5Query.maxBars, MTF_M5_CAP);
  const loadTf = async (timeframe, requestedMax) => {
    const query = backtestPriceHistoryQuery(
      fromSec,
      toSec,
      timeframe,
      undefined,
      timeframe === 5 ? m5Max : requestedMax,
    );
    return mt5.priceHistory(terminalId, {
      symbol,
      timeframe,
      maxBars: Math.min(query.maxBars, timeframe === 5 ? m5Max : requestedMax ?? query.maxBars),
      fromTime: query.fromTime,
      toTime: query.toTime,
    });
  };

  const mtfTrendBars = await loadMtfTrendBarSet(loadTf, m5Max);
  const preset = resolveBacktestRunPreset('MTF_TREND_FOLLOWING');
  const params = mergeStrategyParams('MTF_TREND_FOLLOWING', {});

  const report = buildBacktestReport({
    preset,
    symbol,
    params,
    bars: mtfTrendBars.m5,
    mtfTrendBars,
    fromDate,
    toDate,
    fromSec,
    toSec,
    lots: 0.01,
    usdInr: 1,
    rateSource: 'manual',
    spread: 0.35,
    slippage: 0.05,
    exitMode: 'LADDER',
    tradingDays: 'ALL',
    loadedAt: new Date().toISOString(),
  });

  const closed = report.trades.filter((t) => t.exit !== 'OPEN');
  const buyTrades = closed.filter((t) => t.side === 'BUY').length;
  const sellTrades = closed.filter((t) => t.side === 'SELL').length;
  const slHits = closed.filter((t) => t.exit === 'STOP_LOSS').length;
  const monthly = new Map();
  for (const t of closed) {
    const key = monthKey(t.time);
    const row = monthly.get(key) ?? { trades: 0, netUsd: 0, wins: 0 };
    row.trades += 1;
    row.netUsd += t.pnlUsd;
    if (t.netPoints > 0) row.wins += 1;
    monthly.set(key, row);
  }

  const s = report.summary;
  console.log(
    JSON.stringify(
      {
        strategy: report.strategyName,
        symbol: report.symbol,
        fromDate,
        toDate,
        spread: report.spread,
        slippage: report.slippage,
        barsM5: mtfTrendBars.m5.length,
        historyNote: report.historyNote,
        totalTrades: s.signals,
        buyTrades,
        sellTrades,
        winningTrades: s.wins,
        losingTrades: s.losses,
        breakevenTrades: s.breakeven,
        winRate: s.winRate,
        netProfitUsd: s.pnlUsd,
        netPoints: s.netPoints,
        profitFactor: s.profitFactor,
        maxDrawdownUsd: s.maxDrawdownUsd,
        tp1HitCount: s.tp1Hits,
        tp2HitCount: s.tp2Hits,
        tp3HitCount: s.tp3Hits,
        slHitCount: slHits,
        monthlyPerformance: [...monthly.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([month, row]) => ({
            month,
            trades: row.trades,
            netProfitUsd: Math.round(row.netUsd * 100) / 100,
            winRate: row.trades ? Math.round((row.wins / row.trades) * 10000) / 100 : 0,
          })),
      },
      null,
      2,
    ),
  );
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  try {
    await mongoose.disconnect();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
