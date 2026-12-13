jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: unknown) => target,
  Logger: class {
    log() {}
    warn() {}
  },
}));
jest.mock('./telegram-mtproto-client.service', () => ({ TelegramMtprotoClientService: class {} }));

import { TelegramGroupDiscoveryService } from './telegram-group-discovery.service';
import bigInt from 'big-integer';
import { Api, type TelegramClient } from 'telegram';
import { iterDialogs } from 'telegram/client/dialogs';

describe('Telegram group discovery', () => {
  it('discovers a supergroup through the actual GramJS dialog iterator', async () => {
    const id = bigInt('4389004598');
    const peer = new Api.PeerChannel({ channelId: id });
    const channel = new Api.Channel({
      id,
      accessHash: bigInt(123),
      title: 'FOREX ALERTS',
      megagroup: true,
      photo: new Api.ChatPhotoEmpty(),
      date: 123,
    });
    const dialog = new Api.Dialog({
      peer,
      topMessage: 3,
      readInboxMaxId: 0,
      readOutboxMaxId: 0,
      unreadCount: 0,
      unreadMentionsCount: 0,
      unreadReactionsCount: 0,
      notifySettings: new Api.PeerNotifySettings({}),
    });
    const response = new Api.messages.Dialogs({
      dialogs: [dialog],
      messages: [{ peerId: peer, id: 3, date: 123 } as Api.Message],
      chats: [channel],
      users: [],
    });
    const client = {
      invoke: jest.fn().mockResolvedValue(response),
      iterDialogs(options: Parameters<typeof iterDialogs>[1]) {
        return iterDialogs(client as unknown as TelegramClient, options);
      },
    };
    const service: TelegramGroupDiscoveryService = Object.assign(
      Object.create(TelegramGroupDiscoveryService.prototype),
      {
        mtproto: { getClient: jest.fn().mockResolvedValue(client) },
        logger: { log: jest.fn(), warn: jest.fn() },
      },
    );

    await expect(service.listGroups('owner')).resolves.toEqual([
      expect.objectContaining({ chatId: '-1004389004598', title: 'FOREX ALERTS' }),
    ]);
  });

  it('rejects a partial scan if the archived dialogs cannot be read', async () => {
    const client = {
      iterDialogs: jest.fn(async function* (options: { archived?: boolean }) {
        if (options.archived) throw new Error('archive unavailable');
        yield* [];
      }),
    };
    const service: TelegramGroupDiscoveryService = Object.assign(
      Object.create(TelegramGroupDiscoveryService.prototype),
      {
        mtproto: { getClient: jest.fn().mockResolvedValue(client) },
        logger: { log: jest.fn(), warn: jest.fn() },
      },
    );

    await expect(service.listGroups('owner')).rejects.toThrow('archive unavailable');
  });
});
