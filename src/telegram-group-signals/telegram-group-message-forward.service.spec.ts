const warn = jest.fn();
jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: unknown) => target,
  ServiceUnavailableException: class ServiceUnavailableException extends Error {},
  Logger: class {
    warn = warn;
  },
}));
jest.mock('@nestjs/mongoose', () => ({
  InjectModel: () => () => undefined,
}));
jest.mock('../auto-trade/telegram-alert.service', () => ({ TelegramAlertService: class {} }));
jest.mock('./schemas/telegram-user-link.schema', () => ({ TelegramUserLink: class {} }));

import bigInt from 'big-integer';
import { Model } from 'mongoose';
import { TelegramClient } from 'telegram';
import { Api } from 'telegram/tl';
import { TelegramAlertService } from '../auto-trade/telegram-alert.service';
import { TelegramGroupMessageForwardService } from './telegram-group-message-forward.service';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';

describe('TelegramGroupMessageForwardService', () => {
  const ownerId = '507f1f77bcf86cd799439011';
  const sourceId = '-1004389004598';
  const destinationId = '-1004476147220';
  const peerId = new Api.PeerChannel({ channelId: bigInt('4389004598') });

  function channel(noforwards = false, min = false) {
    return new Api.Channel({
      id: bigInt('4389004598'), title: 'Source', photo: new Api.ChatPhotoEmpty(),
      date: 1, noforwards, min,
    });
  }

  function message(chat: Api.Chat | Api.Channel | undefined = channel()) {
    const result = new Api.Message({ id: 42, peerId, message: 'Buy gold', date: 1 });
    jest.spyOn(result, 'getChat').mockResolvedValue(chat);
    jest.spyOn(result, 'downloadMedia').mockResolvedValue(Buffer.from('image'));
    return result;
  }

  function photo(ttlSeconds?: number) {
    return new Api.MessageMediaPhoto({
      ttlSeconds,
      photo: new Api.Photo({
        id: bigInt(1), accessHash: bigInt(2), fileReference: Buffer.alloc(0), date: 1, dcId: 1,
        sizes: [new Api.PhotoSize({ type: 'x', w: 1, h: 1, size: 5 })],
      }),
    });
  }

  function createService() {
    const telegram = {
      hasBotToken: jest.fn().mockReturnValue(true),
      sendRelayedMessage: jest.fn().mockResolvedValue(undefined),
    };
    const query = {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue({
        status: 'connected', forwardMessagesEnabled: true, forwardMessagesToChatId: destinationId,
      }),
    };
    const links = { findOne: jest.fn().mockReturnValue(query) };
    const service = new TelegramGroupMessageForwardService(
      telegram as unknown as TelegramAlertService,
      links as unknown as Model<TelegramUserLink>,
    );
    return { service, telegram };
  }

  it('relays source text and formatting to the destination bot without source bot access', async () => {
    const { service, telegram } = createService();
    const msg = message();
    const resolveInputChat = jest.spyOn(msg, 'getInputChat');
    msg.entities = [new Api.MessageEntityBold({ offset: 0, length: 3 })];
    await service.maybeForwardLive(ownerId, sourceId, msg);
    expect(telegram.sendRelayedMessage).toHaveBeenCalledWith(destinationId, {
      text: 'Buy gold', entities: [{ type: 'bold', offset: 0, length: 3 }],
    });
    expect(resolveInputChat).toHaveBeenCalled();
  });

  it('relays a basic-group photo with its caption', async () => {
    const { service, telegram } = createService();
    const chat = new Api.Chat({
      id: bigInt(123), title: 'Source', photo: new Api.ChatPhotoEmpty(),
      participantsCount: 1, date: 1, version: 1,
    });

    const msg = message(chat);
    msg.peerId = new Api.PeerChat({ chatId: bigInt(123) });
    msg.media = photo();
    await service.maybeForwardLive(ownerId, '-123', msg);
    expect(telegram.sendRelayedMessage).toHaveBeenCalledWith(destinationId, expect.objectContaining({
      text: 'Buy gold',
      media: expect.objectContaining({ method: 'sendPhoto', field: 'photo', bytes: Buffer.from('image') }),
    }));
  });

  it('resolves an uncached source chat before verifying protection', async () => {
    const { service, telegram } = createService();
    const msg = message();
    jest.spyOn(msg, 'getChat').mockResolvedValue(undefined);
    jest.spyOn(msg, 'getInputChat').mockResolvedValue(undefined);
    const getEntity = jest.fn().mockResolvedValue(channel());
    msg._client = { getEntity } as unknown as TelegramClient;
    await service.maybeForwardLive(ownerId, sourceId, msg);
    expect(getEntity).toHaveBeenCalled();
    expect(telegram.sendRelayedMessage).toHaveBeenCalled();
  });

  it('relays documents using their filename and MIME type', async () => {
    const { service, telegram } = createService();
    const msg = message();
    msg.media = new Api.MessageMediaDocument({ document: new Api.Document({
      id: bigInt(1), accessHash: bigInt(2), fileReference: Buffer.alloc(0), date: 1,
      mimeType: 'application/pdf', size: bigInt(5), dcId: 1,
      attributes: [new Api.DocumentAttributeFilename({ fileName: 'report.pdf' })],
    }) });
    await service.maybeForwardLive(ownerId, sourceId, msg);
    expect(telegram.sendRelayedMessage).toHaveBeenCalledWith(destinationId, expect.objectContaining({
      media: expect.objectContaining({ method: 'sendDocument', filename: 'report.pdf', mimeType: 'application/pdf' }),
    }));
  });

  it('does not send back to the source', async () => {
    const { service, telegram } = createService();
    await service.maybeForwardLive(ownerId, destinationId, message());
    expect(telegram.sendRelayedMessage).not.toHaveBeenCalled();
  });

  it.each(['message', 'chat', 'unknown', 'min', 'ttl', 'message ttl'])(
    'does not relay %s protected or unverifiable content',
    async (kind) => {
      const { service, telegram } = createService();
      const msg = message(kind === 'chat' ? channel(true) : kind === 'min' ? channel(false, true) : channel());
      if (kind === 'message') msg.noforwards = true;
      if (kind === 'unknown') jest.spyOn(msg, 'getChat').mockResolvedValue(undefined);
      if (kind === 'ttl') msg.media = photo(30);
      if (kind === 'message ttl') { msg.media = photo(); msg.ttlPeriod = 30; }
      await service.maybeForwardLive(ownerId, sourceId, msg);
      expect(telegram.sendRelayedMessage).not.toHaveBeenCalled();
      expect(msg.downloadMedia).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/protection|Self-destructing/));
    },
  );

  it('reports an oversized document without downloading it', async () => {
    const { service, telegram } = createService();
    const msg = message();
    msg.media = new Api.MessageMediaDocument({ document: new Api.Document({
      id: bigInt(1), accessHash: bigInt(2), fileReference: Buffer.alloc(0), date: 1,
      mimeType: 'application/pdf', size: bigInt(50 * 1024 * 1024 + 1), dcId: 1, attributes: [],
    }) });
    await service.maybeForwardLive(ownerId, sourceId, msg);
    expect(msg.downloadMedia).not.toHaveBeenCalled();
    expect(telegram.sendRelayedMessage).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('50 MB limit'));
  });

  it('logs download errors without sending incomplete messages', async () => {
    const { service, telegram } = createService();
    const msg = message();
    msg.media = photo();
    jest.spyOn(msg, 'downloadMedia').mockRejectedValue(new Error('download failed'));
    await service.maybeForwardLive(ownerId, sourceId, msg);
    expect(telegram.sendRelayedMessage).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('download failed'));
  });

  it('reports unsupported content without sending a partial text message', async () => {
    const { service, telegram } = createService();
    const msg = message();
    msg.media = new Api.MessageMediaUnsupported();
    await service.maybeForwardLive(ownerId, sourceId, msg);
    expect(telegram.sendRelayedMessage).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unsupported Telegram message media'));
  });

  it('rejects enabling forwarding when the bot token is missing', () => {
    const { service, telegram } = createService();
    telegram.hasBotToken.mockReturnValue(false);
    expect(() => service.assertBotConfigured()).toThrow('TELEGRAM_BOT_TOKEN');
  });
});
