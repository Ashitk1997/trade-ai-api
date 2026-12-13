jest.mock('@nestjs/common', () => ({
  Injectable: () => (target: unknown) => target,
  Logger: class {},
}));
jest.mock('@nestjs/config', () => ({ ConfigService: class {} }));
jest.mock('../notifications/push-voice.service', () => ({ PushVoiceService: class {} }));

import { TelegramAlertService } from './telegram-alert.service';

describe('TelegramAlertService.sendRelayedMessage', () => {
  const service: TelegramAlertService = Object.assign(
    Object.create(TelegramAlertService.prototype),
    { config: { get: jest.fn().mockReturnValue('test-token') } },
  );
  const fetchMock = jest.spyOn(global, 'fetch');

  afterEach(() => fetchMock.mockReset());
  afterAll(() => fetchMock.mockRestore());

  it('sends a new text message with entities and no source chat reference', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, result: { message_id: 7 } })));
    await service.sendRelayedMessage('-1002', {
      text: 'Buy gold', entities: [{ type: 'bold', offset: 0, length: 3 }],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.telegram.org/bottest-token/sendMessage',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          chat_id: '-1002', text: 'Buy gold', entities: [{ type: 'bold', offset: 0, length: 3 }],
        }),
      }),
    );
  });

  it('uploads media to the destination with caption formatting', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, result: { message_id: 7 } })));
    await service.sendRelayedMessage('-1002', {
      text: 'Gold', entities: [{ type: 'bold', offset: 0, length: 4 }],
      media: { method: 'sendPhoto', field: 'photo', filename: 'photo.jpg', mimeType: 'image/jpeg', bytes: Buffer.from('image') },
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.telegram.org/bottest-token/sendPhoto');
    const form = fetchMock.mock.calls[0][1]?.body as FormData;
    expect(form.get('chat_id')).toBe('-1002');
    expect(form.get('caption')).toBe('Gold');
    expect(JSON.parse(String(form.get('caption_entities')))).toEqual([{ type: 'bold', offset: 0, length: 4 }]);
    expect(await (form.get('photo') as Blob).text()).toBe('image');
    expect(form.has('from_chat_id')).toBe(false);
  });

  it('reports bot errors and redacts the token', async () => {
    fetchMock.mockResolvedValue(new Response(
      JSON.stringify({ ok: false, description: 'Bad Request: chat not found test-token' }), { status: 400 },
    ));
    await expect(service.sendRelayedMessage('-1002', { text: 'Hi', entities: [] }))
      .rejects.toThrow('Bad Request: chat not found [redacted]');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not expose the bot token when a network request fails', async () => {
    fetchMock.mockRejectedValue(new Error('failed URL contains test-token'));
    await expect(service.sendRelayedMessage('-1002', { text: 'Hi', entities: [] }))
      .rejects.toThrow('Telegram Bot API could not be reached');
  });
});
