import { SettingsService } from './settings.service';

const id = '65a000000000000000000001';

describe('Fusion profit protect switch', () => {
  const doc: Record<string, any> = { save: async () => undefined };
  const service = Object.assign(Object.create(SettingsService.prototype), { getOrCreate: async () => doc }) as SettingsService;
  const save = async (profitProtect?: Record<string, unknown>) => {
    await service.update('owner', { mt5AutoTradeAccounts: [{ accountId: id, volume: 0.01, profitProtect }] });
    return doc.mt5AutoTradeAccounts[0].profitProtect;
  };
  const numbers = { bookPct: 70, bookRetracePct: 30, bookVolumePct: 50, fullCloseRetracePct: 40, minPeakMode: 'RISK_PCT', reEntryEnabled: false };

  it('stays off after a save and keeps its numbers for when it is switched on again', async () => {
    expect(await save({ ...numbers, enabled: false })).toMatchObject({ ...numbers, enabled: false });
    expect(await save()).toMatchObject({ ...numbers, enabled: false });
    expect(await save({ ...numbers, enabled: true })).toMatchObject({ ...numbers, enabled: true });
  });
});
