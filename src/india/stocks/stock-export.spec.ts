import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { pickStocks, pickYears, ROWS_PAGE, signalsTable, stockCsv, stockFile, watchTable, yearsTable, type ExportStock } from './stock-export';
import { ExportStocksDto } from './stocks.dto';
import { ist } from './stocks.test-data';

const now = ist('12:00');
const view = (zone: 'ABOVE' | 'BELOW' | 'INSIDE', more = {}) => ({ close: 100, zone, conversion: 99, base: 98, cloudTop: 97, cloudBottom: 95, ...more });
const signal = (side: 'BUY' | 'SELL', time: string) => ({ side, barTime: ist(time), entry: 100, stopLoss: 95, parts: 1 });
const stocks: ExportStock[] = [
  { symbol: 'AAA', name: 'Aaa Ltd', industry: 'Banks', price: 110, changePercent: 1.5, view: view('ABOVE', { signal: signal('BUY', '10:00') }) },
  { symbol: 'BBB', name: 'Bbb, Sons Ltd', industry: 'Power', price: 110, changePercent: -2, view: view('BELOW', { signal: signal('SELL', '11:00') }) },
  { symbol: 'CCC', name: 'Ccc Ltd', industry: 'Banks', price: 50, view: view('ABOVE', { range: 'flat cloud' }) },
  { symbol: 'DDD', name: 'Ddd Ltd', industry: 'Power', view: null },
];
const symbols = (...args: [Parameters<typeof pickStocks>[1], string[]?, string?, string?]) => pickStocks(stocks, args[0], args[1] ?? [], args[2], args[3]).map((row) => row.symbol);

describe('Nifty 500 download', () => {
  it('keeps the rows and the order of the page', () => {
    expect(symbols('all')).toEqual(['BBB', 'AAA', 'CCC', 'DDD']);
    expect(symbols('buy')).toEqual(['AAA']);
    expect(symbols('sell')).toEqual(['BBB']);
    expect(symbols('above')).toEqual(['AAA']);
    expect(symbols('range')).toEqual(['CCC']);
    expect(symbols('star', ['DDD'])).toEqual(['DDD']);
    expect(symbols('all', [], ' sons ')).toEqual(['BBB']);
    expect(symbols('all', [], '', 'Banks')).toEqual(['AAA', 'CCC']);
  });

  it('writes plain numbers and India time in the CSV', () => {
    const table = watchTable(pickStocks(stocks, 'all', []), { timeframe: 15, barTime: ist('11:45'), filter: 'all', now });
    const lines = stockCsv(table).trim().split('\r\n');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toBe('BBB,"Bbb, Sons Ltd",Power,15m,110,-2,Below cloud,,SELL,2026-12-16 11:00,100,95,1,-10,99,98,97,95');
    expect(lines[2]).toContain('2026-12-16 10:00,100,95,1,10,');
    expect(lines[4]).toMatch(/^DDD,Ddd Ltd,Power,15m,,,Not enough candles,/);
    expect(lines.every((line) => line.replace(/"[^"]*"/g, '').split(',').length === 18)).toBe(true);
    expect(table.filename).toBe('nifty500-watch-15m-all-2026-12-16');
  });

  it('lists the signals; day candles have no clock', () => {
    const base = { symbol: 'AAA', side: 'BUY', barTime: ist('00:00'), entry: 100, stopLoss: 95, parts: [] };
    const table = signalsTable([{ ...base, open: true }, { ...base, open: false, exitReason: 'STOP_LOSS', exitPrice: 95, exitTime: ist('00:00'), percent: -5 }], { timeframe: 1440, now });
    expect(stockCsv(table).trim().split('\r\n').slice(1)).toEqual([
      '2026-12-16,AAA,1D,BUY,100,95,Open,0,,,', '2026-12-16,AAA,1D,BUY,100,95,Stop loss,0,95,2026-12-16,-5',
    ]);
  });

  it('lists the years, best first, a stock without a result last', () => {
    const year = (change: number | undefined, fromHigh: number, fromLow: number) => ({ change, years: [10, null, -5, 1, 2], high: 120, low: 80, fromHigh, fromLow });
    const rows = [
      { ...stocks[0], year: year(5, -20, 30) }, { ...stocks[1], year: year(-8, -30, 2) }, { ...stocks[2], year: year(40, -1, 90) }, { ...stocks[3], year: year(undefined, -9, 9) },
    ];
    const names = (...args: [Parameters<typeof pickYears>[1], Parameters<typeof pickYears>[5]?]) => pickYears(rows, args[0], ['BBB'], '', '', args[1]).map((row) => row.symbol);
    expect(names('all')).toEqual(['CCC', 'AAA', 'BBB', 'DDD']);
    expect(names('all', 'down')).toEqual(['BBB', 'AAA', 'CCC', 'DDD']);
    expect(names('all', 'name')).toEqual(['AAA', 'BBB', 'CCC', 'DDD']);
    expect([names('up'), names('down'), names('high'), names('low'), names('star')]).toEqual([['CCC', 'AAA'], ['BBB'], ['CCC'], ['BBB'], ['BBB']]);
    const lines = stockCsv(yearsTable(pickYears(rows, 'all', []), { barTime: 0, filter: 'all', now })).trim().split('\r\n');
    expect(lines[0]).toContain('2026 so far %,2025 %,2024 %,2023 %,2022 %,2021 %,52-week high');
    expect(lines[1]).toBe('CCC,Ccc Ltd,Banks,50,40,10,,-5,1,2,120,-1,80,90');
  });

  it('puts every stock in the PDF', async () => {
    const many = Array.from({ length: ROWS_PAGE + 1 }, (_, i) => ({ ...stocks[i % 4], symbol: `S&${i}` }));
    const file = await stockFile(watchTable(many, { timeframe: 60, barTime: 0, filter: 'all', now }), 'pdf', now);
    const pdf = Buffer.from(file.data, 'base64').toString('latin1');
    expect(file).toMatchObject({ filename: 'nifty500-watch-1h-all-2026-12-16.pdf', mimeType: 'application/pdf', trades: ROWS_PAGE + 1 });
    expect(pdf.startsWith('%PDF')).toBe(true);
    expect(pdf).toMatch(/\/Count 2\b/);
  });

  it('checks the query', () => {
    const errors = (query: object) => validateSync(plainToInstance(ExportStocksDto, query)).map((one) => one.property);
    expect(errors({ timeframe: '15', format: 'csv', list: 'watch', filter: 'buy' })).toEqual([]);
    expect(errors({ timeframe: '525600', format: 'pdf', list: 'watch', filter: 'high', sort: 'down' })).toEqual([]);
    expect(errors({ timeframe: '5', format: 'xls', list: 'other', filter: 'x' }).sort()).toEqual(['filter', 'format', 'list', 'timeframe']);
  });
});
