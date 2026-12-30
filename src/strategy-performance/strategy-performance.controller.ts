import { BadRequestException, Controller, Get, Header, Query, Req, UseGuards } from '@nestjs/common';
import { StrategyAccessService } from '../access/strategy-access.service';
import { strategyKey, type StrategyMarket } from '../access/strategy-access.util';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { readPeriod } from './performance-period';
import { StrategyPerformanceService } from './strategy-performance.service';

const NOTE = 'Backtest results on past data, before spread, brokerage and taxes unless stated. Past results do not guarantee future returns.';

/** Only the strategies that are switched on for the reader. */
function shown<T extends { rows: Array<{ strategyId: string }> }>(set: T | null, on: (id: string) => boolean): T | null {
  return set && { ...set, rows: set.rows.filter(({ strategyId }) => on(strategyId)) };
}

/** Dashboard: India and forex. */
@Controller('strategy-performance')
@UseGuards(AuthGuard)
export class StrategyPerformanceController {
  constructor(private readonly performance: StrategyPerformanceService, private readonly rules: StrategyAccessService) {}

  /** `from` and `to` (IST days) limit the results of every market. */
  @Get()
  async overview(@Req() req: AuthenticatedRequest, @Query('from') from?: string, @Query('to') to?: string) {
    const period = readPeriod(from, to);
    if (!period && (from || to)) throw new BadRequestException('Give both dates as YYYY-MM-DD, the start first.');
    const [india, forex, forexEngine] = await Promise.all([
      this.performance.india(period), this.performance.forex(period), this.performance.forexEngine(false, period),
    ]);
    const { allows } = await this.rules.of(req.user.id);
    const on = (market: StrategyMarket) => (id: string) => allows(market, id);
    return { india: shown(india, on('INDIA')), forex: shown(forex, on('FOREX')), forexEngine: shown(forexEngine, on('FOREX')), note: NOTE };
  }

  /** One year of each strategy, shown on its card under All strategies. */
  @Get('year')
  async year(@Req() req: AuthenticatedRequest) {
    const [rows, { allows }] = await Promise.all([this.performance.year(), this.rules.of(req.user.id)]);
    return { rows: rows.filter((row) => allows(row.currency === 'INR' ? 'INDIA' : 'FOREX', row.strategyId)), note: NOTE };
  }
}

/**
 * Website, no sign-in: forex only. India results stay behind the login until the advertising rules for
 * Indian market strategy results are checked.
 */
@Controller('strategy-performance/public')
export class PublicStrategyPerformanceController {
  constructor(private readonly performance: StrategyPerformanceService, private readonly rules: StrategyAccessService) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=600')
  async overview() {
    const [forex, forexEngine] = await Promise.all([this.performance.forex(), this.performance.forexEngine(true)]);
    const disabled = await this.rules.disabled();
    const on = (id: string) => !disabled.includes(strategyKey('FOREX', id));
    return { forex: shown(forex, on), forexEngine: shown(forexEngine, on), note: NOTE };
  }
}
