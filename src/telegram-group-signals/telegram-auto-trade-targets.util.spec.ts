import { Types } from 'mongoose';
import type { TelegramUserLink } from './schemas/telegram-user-link.schema';
import { normalizeAutoTradeAccountRows, resolveTelegramAutoTradeTargets } from './telegram-auto-trade-targets.util';

describe('resolveTelegramAutoTradeTargets', () => {
  it('prefers autoTradeAccounts rows', () => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();
    const link = {
      autoTradeAccounts: [
        { accountId: a, volume: 0.02 },
        { accountId: b, volume: 0.05 },
      ],
    } as unknown as TelegramUserLink;
    expect(resolveTelegramAutoTradeTargets(link)).toEqual([
      { accountId: String(a), volume: 0.02 },
      { accountId: String(b), volume: 0.05 },
    ]);
  });

  it('falls back to legacy single account', () => {
    const a = new Types.ObjectId();
    const link = {
      autoTradeAccounts: [],
      autoTradeAccountId: a,
      autoTradeVolume: 0.03,
    } as unknown as TelegramUserLink;
    expect(resolveTelegramAutoTradeTargets(link)).toEqual([{ accountId: String(a), volume: 0.03 }]);
  });
});

describe('normalizeAutoTradeAccountRows', () => {
  it('dedupes and clamps volume', () => {
    const id = new Types.ObjectId().toHexString();
    const rows = normalizeAutoTradeAccountRows([
      { accountId: id, volume: 0.005 },
      { accountId: id, volume: 0.04 },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].volume).toBe(0.01);
  });
});