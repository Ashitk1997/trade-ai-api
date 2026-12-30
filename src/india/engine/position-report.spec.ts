import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildPositionReport, historyInsights, imagesPdf, positionReportPdf, positionReportPng, positionsCsv, reportCaption, reportFilename,
  reportPageSvgs, type HistoryRow,
} from './position-report';

const row = (over: Partial<HistoryRow> & { id: string; tradingDay: string; pnl: number }): HistoryRow => ({
  mode: 'PAPER', strategyId: 'OPENING_RANGE_RETEST', strategyName: 'Opening Range Retest', underlying: 'NIFTY', timeframe: 5,
  side: 'BUY', contract: 'NIFTY 25450 CE', lots: 10, quantity: 650, entryPrice: 160, exitPrice: 161, target1Done: false,
  target1Price: undefined, points: 1, capital: 104_000, charges: 100, netPnl: over.pnl - 100, exitReason: 'MANUAL',
  entryAt: new Date(`${over.tradingDay}T07:30:00Z`), exitAt: new Date(`${over.tradingDay}T08:00:00Z`),
  ...over,
} as HistoryRow);

// Newest first, like the history.
const rows: HistoryRow[] = [
  row({ id: 'a', tradingDay: '2026-12-23', pnl: 33_600, strategyId: 'RANGE', strategyName: '15m Range Retest (50% SL)', underlying: 'SENSEX', contract: 'SENSEX 82800 CE', exitReason: 'TARGET', target1Done: true, target1Price: 300, premiumHigh: 330, highPoints: 170, highPnl: 34_000 }),
  row({ id: 'b', tradingDay: '2026-12-23', pnl: -3_120, exitReason: 'STOP_LOSS', mode: 'LIVE' }),
  row({ id: 'c', tradingDay: '2026-12-22', pnl: 1_890, premiumHigh: 165, highPoints: 5, highPnl: 3_250 }),
  row({ id: 'd', tradingDay: '2026-12-21', pnl: -5_000, exitReason: 'STOP_LOSS' }),
];

describe('India positions report', () => {
  it('works out the insights from the trades', () => {
    const k = historyInsights(rows);
    expect(k.losses).toBe(2);
    expect(k.best).toMatchObject({ id: 'a', netPnl: 33_500 });
    expect(k.worst).toMatchObject({ id: 'd', netPnl: -5_100 });
    expect(k.avgWin).toBe((33_500 + 1_790) / 2);
    expect(k.avgLoss).toBe((-3_220 - 5_100) / 2);
    expect(k.profitFactor).toBe(Math.round(((33_500 + 1_790) / 8_320) * 100) / 100);
    // Oldest first: −5100, +1790, −3220, +33500, so the running net falls to −6530 from the start (0).
    expect(k.daily.map((d) => d.day)).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
    expect(k.daily[2].cumulative).toBe(-5_100 + 1_790 + 30_280);
    expect(k.maxDrawdown).toBe(6_530);
    expect(k.byStrategy[0]).toMatchObject({ id: 'RANGE', trades: 1, wins: 1, winRate: 100, netPnl: 33_500 });
    expect(k.byIndex.map((g) => g.id)).toEqual(['SENSEX', 'NIFTY']);
    // HIGH only over the trades that have one (a and c): missed = HIGH P&L − P&L.
    expect(k.high).toEqual({ trades: 2, points: 175, pnl: 37_250, missed: 37_250 - 33_600 - 1_890 });
    expect(k.exits).toEqual(expect.arrayContaining([{ reason: 'STOP_LOSS', label: 'Stop loss', count: 2, netPnl: -8_320 }]));
    // Every sample trade opened at 07:30 UTC = 13:00 IST.
    expect(k.byHour).toEqual([{ hour: 13, trades: 4, wins: 2, netPnl: 26_970 }]);
    expect(k.byStrategy[0].returnPct).toBe(32.21); // 33,500 on 1,04,000 of premium
  });

  it('has no profit factor, best or worst when there is nothing to show', () => {
    const k = historyInsights([]);
    expect(k).toMatchObject({ profitFactor: null, best: undefined, worst: undefined, maxDrawdown: 0, daily: [] });
  });

  it('writes a CSV with every trade and the totals', () => {
    const report = buildPositionReport({ from: '2026-12-21', to: '2026-12-23', filters: { mode: 'ALL' }, rows });
    const csv = positionsCsv(report);
    const lines = csv.replace('\uFEFF', '').trim().split('\r\n');
    expect(lines[0]).toContain('Net P&L');
    expect(lines).toHaveLength(1 + rows.length + 2);
    expect(lines[1]).toContain('SENSEX 82800 CE');
    expect(lines[1]).toContain('15m Range Retest (50% SL)');
    expect(lines[0].endsWith('High price,High points,High P&L')).toBe(true);
    expect(lines[1].endsWith('330,170,34000')).toBe(true);
    expect(lines[lines.length - 1].endsWith('175,37250')).toBe(true);
    expect(lines[lines.length - 1]).toContain(String(report.summary.netPnl));
    expect(reportFilename(report, 'csv')).toBe('india-positions-2026-12-21_to_2026-12-23.csv');
  });

  it('makes a PDF with a summary page and the trade pages, and a picture and caption for Telegram', async () => {
    const many = Array.from({ length: 60 }, (_, i) => row({
      id: `m${i}`, tradingDay: `2026-12-${String(23 - Math.floor(i / 6)).padStart(2, '0')}`, pnl: i % 3 === 0 ? -1_500 : 2_400,
    }));
    const report = buildPositionReport({ from: '2026-12-14', to: '2026-12-23', filters: { underlying: 'NIFTY' }, rows: [...rows, ...many].sort((x, y) => y.tradingDay.localeCompare(x.tradingDay)) });
    expect(reportPageSvgs(report)).toHaveLength(1 + 3); // 64 trades plus a line per day (and one per page a day goes on), 34 lines a page
    const pdf = await positionReportPdf(report);
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Count 4');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    const png = await positionReportPng(report);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const caption = reportCaption(report);
    expect(caption).toContain('India Closed Positions');
    expect(caption).toContain(`Trades <b>${report.rows.length}</b>`);
    expect(caption).toContain('HIGH P&amp;L +₹37,250');
    expect(caption.length).toBeLessThanOrEqual(1024);
    if (process.env.REPORT_SAMPLE_DIR) {
      writeFileSync(join(process.env.REPORT_SAMPLE_DIR, 'sample.pdf'), pdf);
      writeFileSync(join(process.env.REPORT_SAMPLE_DIR, 'sample.png'), png);
      const { default: sharp } = await import('sharp');
      writeFileSync(join(process.env.REPORT_SAMPLE_DIR, 'sample-p2.png'), await sharp(Buffer.from(reportPageSvgs(report)[1])).png().toBuffer());
    }
  });

  it('points the xref table at each object', () => {
    const pdf = imagesPdf([{ jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), width: 10, height: 20 }], 'T').toString('latin1');
    const start = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(start, start + 4)).toBe('xref');
    const offsets = [...pdf.slice(start).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
    offsets.forEach((offset, i) => expect(pdf.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
  });
});
