import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { normalizeReentrySlRows, reentrySlPointsFor } from './reentry-sl-by-symbol.util';
import { normalizeProfitProtectSettings } from '../telegram-group-signals/telegram-profit-protect.util';
import { normalizeAutoTradeAccountRows } from '../telegram-group-signals/telegram-auto-trade-targets.util';
import { fusionAiProfitProtect } from '../fusion-agent/common/fusion-ai-profit-protect';
import { ManualProfitProtectSettingsDto } from '../brokers/dto/manual-profit-protect-bulk.dto';

const rows = [{ symbol: 'XAUUSD', points: 5 }, { symbol: 'BTCUSD', points: 50 }, { symbol: 'US30', points: 40 }];
const id = '65a000000000000000000001';

describe('re-entry SL per symbol', () => {
  it.each([['XAUUSDm', 5], ['GOLD#', 5], ['btcusd.r', 50], ['US30.cash', 40], ['EURUSD', 10]])('%s → %s points', (symbol, points) => {
    expect(reentrySlPointsFor(rows, symbol, 10)).toBe(points);
  });

  it('cleans rows, keeps the last of a repeated symbol, and tells "not sent" from "cleared"', () => {
    expect(normalizeReentrySlRows([{ symbol: 'xauusdm', points: 4 }, { symbol: 'XAUUSD', points: 6 }, { symbol: '', points: 3 }, { symbol: 'BTCUSD', points: 0 }, null]))
      .toEqual([{ symbol: 'XAUUSD', points: 6 }]);
    expect(normalizeReentrySlRows(undefined)).toBeUndefined();
    expect(normalizeReentrySlRows([])).toEqual([]);
  });

  it('survives the settings normalizers with profit protection on or off', () => {
    for (const enabled of [true, false]) {
      expect(normalizeProfitProtectSettings({ enabled, reEntrySlBySymbol: rows }).reEntrySlBySymbol).toEqual(rows);
      expect(fusionAiProfitProtect({ enabled, reEntrySlBySymbol: rows }).reEntrySlBySymbol).toEqual(rows);
    }
  });

  it('keeps the stored list when a client does not send one, and clears it on []', () => {
    const stored = [{ accountId: id, profitProtect: { reEntrySlBySymbol: rows } }];
    const save = (reEntrySlBySymbol?: typeof rows) =>
      normalizeAutoTradeAccountRows([{ accountId: id, volume: 0.1, profitProtect: { enabled: true, reEntrySlBySymbol } }], stored)[0]!.profitProtect?.reEntrySlBySymbol;
    expect(save()).toEqual(rows);
    expect(save([])).toEqual([]);
    expect(save([rows[1]!])).toEqual([rows[1]]);
  });

  it('keeps the stored protection when a client sends none, and turns it off only when asked', () => {
    const stored = [{ accountId: id, profitProtect: { enabled: true, bookPct: 80, lossGuard: { enabled: true, bufferUsdPer001: 2 } } }];
    const save = (profitProtect?: { enabled: boolean }) =>
      normalizeAutoTradeAccountRows([{ accountId: id, volume: 0.1, profitProtect }], stored)[0]!.profitProtect;
    expect(save()).toMatchObject({ enabled: true, bookPct: 80, lossGuard: { enabled: true, bufferUsdPer001: 2 } });
    expect(save({ enabled: false })).toBeUndefined();
  });

  it('the API accepts valid rows and rejects a zero distance', () => {
    const check = (points: number) =>
      validateSync(plainToInstance(ManualProfitProtectSettingsDto, { enabled: true, reEntrySlBySymbol: [{ symbol: 'BTCUSD', points }] }), { whitelist: true, forbidNonWhitelisted: true });
    expect(check(50)).toHaveLength(0);
    expect(check(0)).toHaveLength(1);
  });
});
