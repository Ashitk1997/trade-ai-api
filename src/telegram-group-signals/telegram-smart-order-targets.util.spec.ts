import { Types } from 'mongoose';
import { resolveSmartOrderExecutionTargets } from './telegram-smart-order-targets.util';
import type { TelegramUserLink } from './schemas/telegram-user-link.schema';

describe('resolveSmartOrderExecutionTargets', () => {
  const accountId = new Types.ObjectId();
  const targets = [{ accountId: String(accountId), volume: 0.02 }];

  it('uses per-account smartOrder on autoTradeAccounts', () => {
    const link = {
      autoTradeAccounts: [
        {
          accountId,
          volume: 0.02,
          smartOrder: { enabled: true, volume: 0.04, stopLossPoints: 5, takeProfitPoints: 12 },
        },
      ],
      smartOrders: [],
    } as unknown as TelegramUserLink;
    const rows = resolveSmartOrderExecutionTargets(link, targets);
    expect('error' in rows).toBe(false);
    if ('error' in rows) return;
    expect(rows).toEqual([
      {
        accountId: String(accountId),
        volume: 0.04,
        smartOrder: { stopLossPoints: 5, takeProfitPoints: 12 },
      },
    ]);
  });

  it('falls back to legacy smartOrders array', () => {
    const link = {
      autoTradeAccounts: [{ accountId, volume: 0.01 }],
      smartOrders: [
        { accountId, volume: 0.03, stopLossPoints: 4, takeProfitPoints: 8 },
      ],
    } as unknown as TelegramUserLink;
    const rows = resolveSmartOrderExecutionTargets(link, targets);
    expect('error' in rows).toBe(false);
    if ('error' in rows) return;
    expect(rows[0].volume).toBe(0.03);
    expect(rows[0].smartOrder).toEqual({ stopLossPoints: 4, takeProfitPoints: 8 });
  });
});