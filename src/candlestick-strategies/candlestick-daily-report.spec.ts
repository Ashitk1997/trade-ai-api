import { CandlestickDailyReportService } from './candlestick-daily-report.service';

describe('candlestick daily report date', () => {
  it('defaults to today in IST and reads that IST day', async () => {
    // 20:00 UTC on 14 Dec is already 15 Dec in India.
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 14, 20));
    const filters: Array<{ signalTime: { $gte: number; $lt: number } }> = [];
    const signals = {
      find: (filter: (typeof filters)[number]) => {
        filters.push(filter);
        return { lean: () => ({ exec: async () => [] }) };
      },
    };
    try {
      const service = new CandlestickDailyReportService(signals as never, {} as never, {} as never);
      const metrics = await service.buildStrategyMetrics('64b000000000000000000001', 'HAMMER');
      await service.buildCombinedMetrics('64b000000000000000000001');
      const start = Date.UTC(2026, 11, 14, 18, 30) / 1000;
      expect(filters.length).toBeGreaterThan(0);
      for (const { signalTime } of filters) expect(signalTime).toEqual({ $gte: start, $lt: start + 86_400 });
      expect(metrics.reportDate).toBe('2026-12-15');
    } finally {
      clock.mockRestore();
    }
  });
});
