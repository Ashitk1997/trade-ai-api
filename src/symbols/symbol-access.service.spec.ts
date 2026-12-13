jest.mock('@nestjs/mongoose', () => ({
  ...jest.requireActual('@nestjs/mongoose'),
  InjectModel: () => () => undefined,
}));

import { ConflictException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { SymbolAccessService } from './symbol-access.service';
import { DEFAULT_SYMBOL_LIST } from './symbol-access.util';

function makeService(initialDisabled: string[] = []) {
  let stored: Array<{ symbol: string; enabled: boolean }> | null = null;
  let disabled = [...initialDisabled];
  const exec = <T>(value: T) => ({ lean: () => ({ exec: async () => value }), exec: async () => value });
  const settings = {
    findOneAndUpdate: jest.fn((_filter: unknown, update: { $setOnInsert: { symbols: typeof stored } }) => {
      if (!stored) stored = update.$setOnInsert.symbols;
      return exec({ symbols: stored });
    }),
    updateOne: jest.fn((_filter: unknown, update: { $set: { symbols: typeof stored } }) => {
      stored = update.$set.symbols;
      return { exec: async () => ({}) };
    }),
  };
  const users = {
    findById: jest.fn(() => ({ select: () => exec({ disabledSymbols: disabled }) })),
    updateOne: jest.fn((_filter: unknown, update: { $set: { disabledSymbols: string[] } }) => {
      disabled = update.$set.disabledSymbols;
      return { exec: async () => ({}) };
    }),
  };
  const service = new SymbolAccessService(settings as never, users as never);
  return { service, settings, users, disabled: () => disabled };
}

const userId = new Types.ObjectId().toString();

describe('SymbolAccessService', () => {
  it('seeds the default list on first read: only XAUUSD on', async () => {
    const { service } = makeService();
    const list = await service.ownerList();
    expect(list).toEqual(DEFAULT_SYMBOL_LIST.map((row) => ({ ...row })));
    const view = await service.forUser(userId);
    expect(view.enabled).toEqual(['XAUUSD']);
  });

  it('refuses trades on owner-disabled symbols and allows unlisted ones', async () => {
    const { service } = makeService();
    await expect(service.assertTradeAllowed(userId, 'XAGUSDm')).rejects.toBeInstanceOf(ConflictException);
    await expect(service.assertTradeAllowed(userId, 'XAUUSD.r')).resolves.toBeUndefined();
    await expect(service.assertTradeAllowed(userId, 'GBPJPY')).resolves.toBeUndefined();
  });

  it('customer can switch off and on an owner-enabled symbol, and is then refused', async () => {
    const { service, disabled } = makeService();
    const off = await service.setUserSymbol(userId, 'xauusd', false);
    expect(off.enabled).toEqual([]);
    expect(disabled()).toEqual(['XAUUSD']);
    await expect(service.assertTradeAllowed(userId, 'XAUUSDm')).rejects.toThrow(/My symbols/);
    const on = await service.setUserSymbol(userId, 'XAUUSD', true);
    expect(on.enabled).toEqual(['XAUUSD']);
    expect(disabled()).toEqual([]);
  });

  it('customer cannot enable an owner-disabled symbol or an unlisted one', async () => {
    const { service } = makeService();
    await expect(service.setUserSymbol(userId, 'XAGUSD', true)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.setUserSymbol(userId, 'GBPJPY', true)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('owner update replaces the list and clears the cache', async () => {
    const { service } = makeService();
    await service.ownerList();
    await service.updateOwnerList('owner', [{ symbol: 'xauusd', enabled: true }, { symbol: 'BTCUSD', enabled: true }]);
    expect((await service.forUser(userId)).enabled).toEqual(['XAUUSD', 'BTCUSD']);
    await expect(service.updateOwnerList('owner', [{ symbol: 'XAU USD', enabled: true }])).rejects.toThrow(/not a valid/);
  });
});
