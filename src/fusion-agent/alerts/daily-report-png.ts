import sharp from 'sharp';
import { formatPriceString } from '../../candlestick-strategies/core/pip-calculation.util';
import { exitForReport, formatIstTime, formatUtcTime, istDateKey, pnlForScalp, statusLabel } from './alert-outcome.util';
import { AlertEvent } from './schemas/alert-event.schema';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtPrice(symbol: string, v?: number): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return formatPriceString(symbol, v);
}

export type ReportRow = AlertEvent & { createdAt?: Date };

export function buildDailyReportSvg(
  rows: ReportRow[],
  reportDateIst: string,
  lots: number,
  usdPerPoint: number,
  inrRate: number,
): string {
  const title = 'Daily alerts performance';
  const subtitle = `Telegram scalp alerts · ${reportDateIst} (IST) · Lots ${lots}`;

  const cols = [
    'Date (IST)',
    'Indian time',
    'UTC time',
    'Script',
    'TF / Side',
    'Entry',
    'Exit',
    'SL',
    'Pts',
    'Pips',
    'P&L ($)',
    'P&L (₹)',
    'Status',
  ];
  const colW = [72, 68, 52, 52, 62, 52, 52, 52, 40, 44, 52, 52, 58];
  const tableW = colW.reduce((a, b) => a + b, 0);
  const rowH = 22;
  const headerH = 28;

  const dataLines: string[] = [];
  if (!rows.length) {
    dataLines.push(`<text x="16" y="0" font-family="Segoe UI, Arial" font-size="11" fill="#444">No Telegram alerts on this day.</text>`);
  } else {
    rows.forEach((a, i) => {
      const created = a.createdAt ? new Date(a.createdAt) : new Date();
      const exit = exitForReport(a);
      const pnl = pnlForReport(a, exit, lots, usdPerPoint, inrRate);
      const cells = [
        istDateKey(created),
        formatIstTime(created),
        formatUtcTime(created),
        a.symbol,
        `${a.timeframe} ${a.decision}`,
        fmtPrice(a.symbol, a.entry),
        fmtPrice(a.symbol, exit),
        fmtPrice(a.symbol, a.sl),
        pnl.points.toFixed(2),
        pnl.pips.toFixed(1),
        pnl.usd.toFixed(2),
        pnl.inr.toFixed(0),
        statusLabel(a),
      ];
      let x = 0;
      const y = i * rowH + 14;
      cells.forEach((cell, ci) => {
        dataLines.push(
          `<text x="${x + 4}" y="${y}" font-family="Consolas, monospace" font-size="9" fill="#222">${esc(String(cell))}</text>`,
        );
        x += colW[ci];
      });
    });
  }

  const headerY = 118 + 18;
  const tableHeader: string[] = [];
  let hx = 0;
  cols.forEach((c, i) => {
    tableHeader.push(
      `<text x="${hx + 4}" y="${headerY}" font-family="Segoe UI, Arial" font-size="9" font-weight="600" fill="#fff">${esc(c)}</text>`,
    );
    hx += colW[i];
  });

  const bodyH = Math.max(40, rows.length * rowH + 16);
  const totalH = 120 + headerH + bodyH;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${tableW + 32}" height="${totalH}">
  <rect width="100%" height="100%" fill="#f5f4ef"/>
  <rect x="0" y="0" width="100%" height="44" fill="#e8922a"/>
  <text x="16" y="28" font-family="Segoe UI, Arial" font-size="18" font-weight="700" fill="#fff">${esc(title)}</text>
  <text x="16" y="62" font-family="Segoe UI, Arial" font-size="13" font-weight="600" fill="#111">XAUUSD / BTCUSD · MRPC scalp</text>
  <text x="16" y="80" font-family="Segoe UI, Arial" font-size="11" fill="#555">${esc(subtitle)}</text>
  <rect x="16" y="96" width="${tableW}" height="22" fill="#9aa0a8" rx="2"/>
  <text x="24" y="111" font-family="Segoe UI, Arial" font-size="10" font-weight="600" fill="#fff">Telegram alert trades</text>
  <rect x="16" y="${118}" width="${tableW}" height="${headerH}" fill="#3d6b8a"/>
  ${tableHeader.join('\n')}
  <rect x="16" y="${118 + headerH}" width="${tableW}" height="${bodyH}" fill="#fff" stroke="#ccc"/>
  <g transform="translate(16, ${118 + headerH + 8})">
    ${dataLines.join('\n')}
  </g>
</svg>`;
}

function pnlForReport(
  a: ReportRow,
  exit: number | undefined,
  lots: number,
  usdPerPoint: number,
  inrRate: number,
) {
  return pnlForScalp(a.symbol, a.decision, a.entry, exit, lots, usdPerPoint, inrRate);
}

export async function renderDailyReportPng(
  rows: ReportRow[],
  reportDateIst: string,
  lots: number,
  usdPerPoint: number,
  inrRate: number,
): Promise<Buffer> {
  const svg = buildDailyReportSvg(rows, reportDateIst, lots, usdPerPoint, inrRate);
  return sharp(Buffer.from(svg)).png().toBuffer();
}