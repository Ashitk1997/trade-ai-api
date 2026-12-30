import { DailyReportService } from '../fusion-agent/alerts/daily-report.service';
import { AlertReportService } from '../india/alerts/alert-report.service';
import { FusionService } from '../india/fusion/fusion.service';
import { TelegramCommandService } from './telegram-command.service';

function service(results: { india: string; fusion: string; agent: string | Error }) {
  const asked: string[] = [];
  const messages: string[] = [];
  const answer = (name: string, result: string | Error) => async (chat: string, day: string) => {
    asked.push(`${name} ${chat} ${day}`);
    if (result instanceof Error) throw result;
    return result;
  };
  const services = new Map<unknown, unknown>([
    [AlertReportService, { sendToChat: answer('india', results.india) }],
    [FusionService, { sendReportToChat: answer('fusion', results.fusion) }],
    [DailyReportService, { sendToChat: answer('agent', results.agent) }],
  ]);
  const telegram = { defaultChatId: () => '-1', sendPlainMessage: async (_chat: string, text: string) => { messages.push(text); } };
  const query = { select: () => query, limit: () => query, lean: () => query, exec: async () => [] };
  const commands = new TelegramCommandService({ get: () => '' } as never, telegram as never, {} as never, { find: () => query } as never, { get: (type: unknown) => services.get(type) } as never);
  const send = (text: string, chat = '-55') => (commands as unknown as { handleCommand(chat: string, text: string): Promise<void> }).handleCommand(chat, text);
  return { asked, messages, send };
}

describe('/ai_report', () => {
  it('sends the three reports of the day with one command, once a minute per group', async () => {
    const { asked, messages, send } = service({ india: 'SENT', fusion: 'SENT', agent: 'SENT' });
    await send('/ai_report@some_bot 2026-12-29');
    expect(asked).toEqual(['india -55 2026-12-29', 'fusion -55 2026-12-29', 'agent -55 2026-12-29']);
    expect(messages).toEqual([]);
    await send('/ai_report');
    expect(asked).toHaveLength(3);
    await send('/ai_report', '-56');
    expect(asked).toHaveLength(6);
  });

  it('a group of one kind of alerts gets only that report, without a word about the others', async () => {
    const { messages, send } = service({ india: 'NOT_LINKED', fusion: 'SENT', agent: 'NOT_LINKED' });
    await send('/ai_report 2026-12-29');
    expect(messages).toEqual([]);
    const none = service({ india: 'NOT_LINKED', fusion: 'NOT_LINKED', agent: 'NOT_LINKED' });
    await none.send('/ai_report 2026-12-29');
    expect(none.messages).toEqual(['This group gets no India or Fusion AI alerts, so there is no report for it.']);
  });

  it('says which report is missing, and a failed one does not stop the others', async () => {
    const { asked, messages, send } = service({ india: 'EMPTY', fusion: 'OPEN', agent: new Error('x') });
    await send('/ai_report 2026-12-29');
    expect(asked).toHaveLength(3);
    expect(messages[0].split('\n')).toEqual([
      'India alerts: nothing on 2026-12-29.', 'India Fusion AI: the trades of 2026-12-29 are still open.',
      'Fusion AI Agent: the report could not be sent. Try again in a minute.',
    ]);
  });

  it('explains a date it cannot read', async () => {
    const { asked, messages, send } = service({ india: 'SENT', fusion: 'SENT', agent: 'SENT' });
    await send('/ai_report 29-12');
    expect(asked).toEqual([]);
    expect(messages[0]).toContain('/ai_report yesterday');
  });
});
