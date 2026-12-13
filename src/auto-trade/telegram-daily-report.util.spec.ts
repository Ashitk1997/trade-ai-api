import {
  applyTelegramHit,
  buildTelegramDailyReportSvg,
  createTelegramAlertRecord,
  summarizeTelegramDay,
  svgToPngBuffer,
} from './telegram-daily-report.util';

describe('telegram daily report', () => {
  it('summarizes wins, losses, and TP hits', () => {
    const base = createTelegramAlertRecord({
      dayKey: '2026-11-07',
      key: 'A',
      strategyId: 'GOLD_SCALP',
      symbol: 'XAUUSD',
      side: 'SELL',
      entry: 2650,
      stopLoss: 2660,
      tp1: 2645,
      tp2: 2640,
      tp3: 2635,
      openedAt: 1_762_000_000_000,
    });
    const win = applyTelegramHit(base, 'TP3', 2635);
    const loss = applyTelegramHit(
      { ...base, key: 'B' },
      'SL',
      2660,
    );
    const summary = summarizeTelegramDay([win, loss], '2026-11-07');
    expect(summary.signals).toBe(2);
    expect(summary.wins).toBe(1);
    expect(summary.losses).toBe(1);
    expect(summary.tp3Hits).toBe(1);
    expect(summary.slHits).toBe(1);
  });

  it('exports daily report SVG to PNG via sharp', async () => {
    const base = createTelegramAlertRecord({
      dayKey: '2026-11-07',
      key: 'A',
      strategyId: 'GOLD_SCALP',
      symbol: 'XAUUSD',
      side: 'SELL',
      entry: 2650,
      stopLoss: 2660,
      tp1: 2645,
      tp2: 2640,
      tp3: 2635,
      openedAt: 1_762_000_000_000,
    });
    const summary = summarizeTelegramDay([base], '2026-11-07');
    const svg = buildTelegramDailyReportSvg({
      dayKey: '2026-11-07',
      symbol: 'XAUUSD',
      strategyLabel: 'Gold Scalp',
      summary,
      trades: [base],
    });
    const png = await svgToPngBuffer(svg);
    expect(png).toBeDefined();
    expect(png!.length).toBeGreaterThan(1000);
  });
});
