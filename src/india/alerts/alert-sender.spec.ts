import { jest } from '@jest/globals';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { AlertSender } from './alert-sender.service';

const answer = (status: number, body: unknown) => ({ ok: status === 200, status, json: async () => body }) as Response;
const sender = () => new AlertSender({ get: () => 'token' } as unknown as ConfigService);

describe('AlertSender', () => {
  let http: jest.SpiedFunction<typeof fetch>;
  const chats = () => http.mock.calls.map(([, init]) => {
    const body = init!.body as string | FormData;
    return typeof body === 'string' ? (JSON.parse(body) as { chat_id: string }).chat_id : body.get('chat_id');
  });
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    http = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => { jest.restoreAllMocks(); });

  it('follows a group that became a supergroup, and remembers its new ID', async () => {
    const moved = answer(400, { ok: false, description: 'group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -1001234567890 } });
    http.mockResolvedValueOnce(moved).mockResolvedValue(answer(200, { ok: true, result: { message_id: 7 } }));
    const one = sender();
    expect(await one.post('-5551234567', 'hello')).toBe(7);
    expect(await one.sendPhoto('-5551234567', Buffer.from('x'), 'day', 'a.png')).toBe(true);
    expect(chats()).toEqual(['-5551234567', '-1001234567890', '-1001234567890']);
  });

  it('gives up at any other refusal, without a second try', async () => {
    http.mockResolvedValue(answer(403, { ok: false, description: 'bot was kicked from the group chat' }));
    expect(await sender().post('-5551234567', 'hello')).toBeNull();
    expect(await sender().sendDocument('-5551234567', Buffer.from('x'), 'a.pdf', 'application/pdf')).toBe(false);
    expect(http).toHaveBeenCalledTimes(2);
  });
});
