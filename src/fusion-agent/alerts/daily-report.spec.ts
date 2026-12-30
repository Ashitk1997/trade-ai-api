import { DailyReportService, reportWindow, withoutRepeats } from './daily-report.service';
import { agentReportPng, agentReportSvg, buildAgentReport } from './daily-report-png';

const at = (text: string) => new Date(`${text}+05:30`);
const alert = (over: Record<string, unknown> = {}) => ({
  ownerId: 'a', symbol: 'XAUUSD', timeframe: '5m', decision: 'BUY', entry: 3500, sl: 3497, tp1: 3503, tp2: 3506, tp3: 3509,
  telegramSentAt: at('2026-12-30T10:00:00'), ...over,
}) as never;

describe('Fusion AI Agent daily report', () => {
  it('covers 11:30 PM to 11:30 PM IST', () => {
    expect(reportWindow(at('2026-12-30T23:29:59').getTime()).day).toBe('2026-12-29');
    expect(reportWindow(at('2026-12-30T23:30:00').getTime())).toEqual({
      start: at('2026-12-29T23:30:00'), end: at('2026-12-30T23:30:00'), day: '2026-12-30',
    });
    expect(reportWindow(at('2026-12-31T08:00:00').getTime()).day).toBe('2026-12-30');
  });

  it('takes results from the TP and SL replies, and leaves open alerts out of the totals', () => {
    const hit = new Date();
    const report = buildAgentReport('2026-12-30', [
      alert({ telegramTp1At: hit, telegramTp2At: hit, exitPrice: 3506 }),
      alert({ decision: 'SELL', sl: 3503, telegramTp1At: hit, telegramSlAt: hit, exitPrice: 3503 }),
      alert({ symbol: 'BTCUSD', entry: 48_000, exitPrice: 48_100, telegramTp1At: hit }),
      alert({ symbol: 'XAGUSD', entry: 40, exitPrice: 39.9, telegramSlAt: hit }),
      alert(),
    ]);
    expect(report.rows.map((row) => [row.result, row.points === undefined ? undefined : Number(row.points.toFixed(2)), row.usd === undefined ? undefined : Number(row.usd.toFixed(2))])).toEqual([
      ['TP2', 6, 6], ['SL (TP1 ✓)', -3, -3], ['TP1', 100, 1], ['SL', -0.1, -5], ['Open', undefined, undefined],
    ]);
    expect(report).toMatchObject({ trades: 5, wins: 2, open: 1, usd: -1 });
    expect(report.symbols).toEqual([{ symbol: 'XAUUSD', usd: 3 }, { symbol: 'BTCUSD', usd: 1 }, { symbol: 'XAGUSD', usd: -5 }]);
  });

  it('lists an alert once that a group got for several accounts, but keeps a signal that came back', () => {
    const list = [
      alert(), alert({ ownerId: 'b', telegramSentAt: at('2026-12-30T10:00:05') }),
      alert({ telegramSentAt: at('2026-12-30T10:20:00') }), alert({ ownerId: 'b', telegramSentAt: at('2026-12-30T10:20:05') }),
    ];
    expect(withoutRepeats(list as never[])).toEqual([list[0], list[2]]);
  });

  it('keeps the picture within the size Telegram takes', async () => {
    const svg = agentReportSvg(buildAgentReport('2026-12-30', Array.from({ length: 300 }, () => alert())));
    expect(Number(/height="(\d+)"/.exec(svg)![1])).toBeLessThan(8_600);
    expect(svg).toContain('200 older not listed');
    expect((await agentReportPng(buildAgentReport('2026-12-30', [alert()]))).subarray(1, 4).toString()).toBe('PNG');
  });

  function service(photo: () => number | null) {
    const rows = [alert(), alert({ ownerId: 'b' }), alert({ ownerId: 'own' }), alert({ ownerId: 'off' })];
    const runs = new Set<string>();
    const sent: string[] = [];
    const model = { find: () => ({ sort: () => ({ lean: async () => rows }) }), distinct: async () => ['a', 'own', 'quiet'] };
    const runModel = {
      updateOne: async ({ istDate }: { istDate: string }) => {
        const fresh = !runs.has(istDate);
        runs.add(istDate);
        return { upsertedCount: fresh ? 1 : 0 };
      },
      deleteOne: async ({ istDate }: { istDate: string }) => runs.delete(istDate),
    };
    const telegram = {
      configured: true, resolveChatId: (chat?: string) => chat || '-1',
      sendPhotoPng: async (_png: Buffer, caption: string, chat: string) => { sent.push(`${chat} ${caption.split('\n')[1]}`); return photo(); },
    };
    const settings = { telegramOpen: async (id: string) => id !== 'closed', getOrCreate: async (id: string) => ({ telegramEnabled: id !== 'off', telegramChatId: id === 'own' ? '-2' : id === 'quiet' ? '-3' : undefined }) };
    return { sent, reports: new DailyReportService(model as never, runModel as never, telegram as never, settings as never) };
  }

  it('sends each group its own report once', async () => {
    const { sent, reports } = service(() => 7);
    const now = at('2026-12-30T23:31:00').getTime();
    await reports.tick(now);
    await reports.tick(now + 60_000);
    expect(sent).toEqual(['-1 1 alert · 0 won · $0.00 (0.01 lot)', '-2 1 alert · 0 won · $0.00 (0.01 lot)']);
  });

  it('sends a group its own report when it asks, as often as it asks', async () => {
    const { sent, reports } = service(() => 7);
    expect(await reports.sendToChat('-2', '2026-12-30')).toBe('SENT');
    expect(await reports.sendToChat('-2', '2026-12-30')).toBe('SENT');
    expect(await reports.sendToChat('-3', '2026-12-30')).toBe('EMPTY');
    expect(await reports.sendToChat('-9', '2026-12-30')).toBe('NOT_LINKED');
    expect(sent).toEqual(Array(2).fill('-2 1 alert · 0 won · $0.00 (0.01 lot)'));
    expect(await service(() => null).reports.sendToChat('-2', '2026-12-30')).toBe('FAILED');
  });

  it('tries again 10 minutes after a failure, and not after noon the next day', async () => {
    let answer: number | null = null;
    const { sent, reports } = service(() => answer);
    const now = at('2026-12-30T23:31:00').getTime();
    await reports.tick(now);
    await reports.tick(now + 60_000);
    expect(sent).toHaveLength(2);
    answer = 7;
    await reports.tick(now + 11 * 60_000);
    expect(sent).toHaveLength(4);
    const late = service(() => 7);
    await late.reports.tick(at('2026-12-31T12:00:00').getTime());
    expect(late.sent).toEqual([]);
  });
});
