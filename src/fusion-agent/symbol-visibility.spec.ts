jest.mock('@nestjs/mongoose', () => ({
  ...jest.requireActual('@nestjs/mongoose'),
  InjectModel: () => () => undefined,
}));

import { SettingsService } from './settings/settings.service';
import { NewsService } from './news/news.service';
import { FusionService } from './sentiment/fusion.service';
import { AlertsService } from './alerts/alerts.service';
import { visibleEventSymbols } from './news/ff-calendar.client';
import { isHiddenSignalPush } from '../notifications/notifications.service';
import { isSymbolBlockMessage, symbolBlockReason } from '../symbols/symbol-access.util';

const list = [
  { symbol: 'XAUUSD', enabled: true },
  { symbol: 'BTCUSD', enabled: true },
  { symbol: 'EURUSD', enabled: false },
];
const disabledBy: Record<string, string[]> = { gold: ['BTCUSD'], both: [], none: ['XAUUSD', 'BTCUSD'] };
const access = {
  visibleTo: async (id: string) => (s: string) => symbolBlockReason(s, list, disabledBy[id]!) === null,
  forUser: async (id: string) => ({ enabled: list.filter((r) => r.enabled && !disabledBy[id]!.includes(r.symbol)).map((r) => r.symbol) }),
};
const goldOnly = (s: string) => symbolBlockReason(s, list, ['BTCUSD']) === null;
const config = { get: (k: string) => (k === 'FUSION_AGENT_SYMBOLS' ? 'XAUUSD,BTCUSD' : undefined) };

function settingsWith(rows: Array<{ ownerId: string; telegramChatId?: string }>) {
  const model = { find: () => ({ select: () => ({ lean: async () => rows }) }) };
  return new SettingsService(model as never, {} as never, config as never, access as never);
}

describe('alerts and news follow My symbols', () => {
  it('sends a bitcoin headline only to chats of users with bitcoin on, and trims the symbols shown', async () => {
    const settings = settingsWith([{ ownerId: 'gold', telegramChatId: '-1001' }, { ownerId: 'both', telegramChatId: '-1002' }]);
    jest.spyOn(settings, 'newsBroadcastChatId').mockImplementation((r) => r.telegramChatId ?? '');
    const chatsFor = (tags: string[]) =>
      settings.listTelegramBroadcastChats('news', ({ visible }) => {
        const shown = tags.filter(visible);
        return shown.length ? shown : null;
      });
    expect(await chatsFor(['BTCUSD'])).toEqual([{ chatId: '-1002', symbols: ['BTCUSD'] }]);
    expect(await chatsFor(['XAUUSD', 'BTCUSD'])).toEqual([
      { chatId: '-1001', symbols: ['XAUUSD'] },
      { chatId: '-1002', symbols: ['XAUUSD', 'BTCUSD'] },
    ]);
  });

  it('does not fall back to the default chat when every user has the symbol off', async () => {
    const settings = settingsWith([{ ownerId: 'gold' }]);
    jest.spyOn(settings, 'newsBroadcastChatId').mockReturnValue('-1001');
    jest.spyOn(settings, 'deliveryChatId').mockReturnValue('-1001');
    expect(await settings.listTelegramBroadcastChats('news', ({ visible }) => (visible('BTCUSD') ? ['BTCUSD'] : null))).toEqual([]);
  });

  it('feeds only headlines of enabled symbols', async () => {
    const news = new NewsService({} as never, {} as never, {} as never, settingsWith([]), config as never);
    const read = jest.spyOn(news, 'list').mockResolvedValue([{ title: 't', symbols: ['XAUUSD', 'BTCUSD'] }] as never);
    expect(await news.listForOwner('gold', 8)).toMatchObject([{ symbols: ['XAUUSD'] }]);
    expect(read).toHaveBeenCalledWith(8, ['XAUUSD']);
    read.mockClear();
    expect(await news.listForOwner('gold', 8, 'BTCUSD')).toEqual([]);
    expect(await news.listForOwner('none', 8)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps calendar events by tag or by the currency of an enabled symbol', () => {
    expect(visibleEventSymbols({ country: 'USD', symbols: ['XAUUSD', 'BTCUSD'] }, goldOnly, ['XAUUSD'])).toEqual(['XAUUSD']);
    const eurOnly = (s: string) => s === 'EURUSD';
    expect(visibleEventSymbols({ country: 'EUR', symbols: ['XAUUSD'] }, eurOnly, ['EURUSD'])).toEqual(['EURUSD']);
    expect(visibleEventSymbols({ country: 'JPY', symbols: ['XAUUSD'] }, eurOnly, ['EURUSD'])).toBeNull();
  });

  it('scans only enabled symbols', async () => {
    const settings = { symbolView: async (id: string) => ({ visible: await access.visibleTo(id), enabled: [] }), getOrCreate: async () => ({}), effectiveAlertTimeframes: () => ['15m'] };
    const fusion = new FusionService({} as never, {} as never, {} as never, settings as never, {} as never, config as never, {} as never, {} as never);
    const scan = jest.spyOn(fusion, 'evaluateSymbol').mockImplementation(async (_o, symbol) => ({ symbol, decision: 'WAIT', finalScore: 0 }) as never);
    jest.useFakeTimers({ now: new Date('2026-01-07T12:00:00Z') }); // Wednesday: gold is open
    try {
      await fusion.evaluateMarket('gold');
      expect(scan.mock.calls.map((c) => c[1])).toEqual(['XAUUSD']);
      scan.mockClear();
      expect((await fusion.evaluateMarket('none')).symbols).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('lists only alerts of enabled symbols, and ends the open signals of a switched-off one', async () => {
    const find = jest.fn((_f: unknown) => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }) }));
    const updateMany = jest.fn(async (_f: unknown, _u: unknown) => undefined);
    const model = { find, updateMany, distinct: async () => ['XAUUSD', 'BTCUSD'] };
    const settings = { telegramOpen: async () => true, symbolView: async (id: string) => ({ visible: await access.visibleTo(id), enabled: [] }), getOrCreate: async () => ({ telegramEnabled: true }) };
    const telegram = { sendMarketBias: jest.fn() };
    const alerts = new AlertsService(
      model as never,
      { evaluateMarket: async () => ({ symbols: [], marketPulse: '', bias: {} }) } as never,
      telegram as never, settings as never, {} as never, config as never,
      { refreshTradeOutcomes: async () => 0 } as never, {} as never,
    );
    await alerts.list('gold');
    expect(find.mock.calls[0]![0]).toEqual({ ownerId: 'gold', symbol: { $in: ['XAUUSD'] } });
    await alerts.runPipelineForOwner('gold');
    expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({ ownerId: 'gold', symbol: { $in: ['BTCUSD'] } }), expect.anything());
    expect(telegram.sendMarketBias).not.toHaveBeenCalled(); // nothing scanned: no empty guide
  });

  it('hides signal notifications of a switched-off symbol but never trade updates', () => {
    const hidden = (source: string, title: string, dedupKey?: string) => isHiddenSignalPush({ source, title, dedupKey }, goldOnly);
    expect(hidden('fusion-agent', 'Fusion · BTCUSD BUY', 'fusion-agent:u1:BTCUSD:15m:BUY:a1')).toBe(true);
    expect(hidden('fusion-agent', 'Fusion · XAUUSD BUY', 'fusion-agent:u1:XAUUSD:15m:BUY:a1')).toBe(false);
    expect(hidden('telegram-signal', 'TG signal · BTCUSD')).toBe(true);
    expect(hidden('fusion-agent', 'BTCUSD re-entry', 're:tg:1')).toBe(false);
    expect(hidden('telegram-signal', 'BTCUSD · SL trail')).toBe(false);
    expect(hidden('broker', 'TG signal · BTCUSD')).toBe(false);
  });

  it('recognises a refusal caused by the symbol switch', () => {
    expect(isSymbolBlockMessage(`Account 1: ${symbolBlockReason('EURUSD', list, [])}`)).toBe(true);
    expect(isSymbolBlockMessage(symbolBlockReason('BTCUSDm', list, ['BTCUSD'])!)).toBe(true);
    expect(isSymbolBlockMessage('Not enough money')).toBe(false);
  });
});
