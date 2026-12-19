import { Controller, Get, Header, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { StrategyPerformanceService } from './strategy-performance.service';

const NOTE = 'Backtest results on past data, before spread, brokerage and taxes unless stated. Past results do not guarantee future returns.';

/** Dashboard: India and forex. */
@Controller('strategy-performance')
@UseGuards(AuthGuard)
export class StrategyPerformanceController {
  constructor(private readonly performance: StrategyPerformanceService) {}

  @Get()
  async overview() {
    const [india, forex, forexEngine] = await Promise.all([
      this.performance.india(), this.performance.forex(), this.performance.forexEngine(),
    ]);
    return { india, forex, forexEngine, note: NOTE };
  }
}

/**
 * Website, no sign-in: forex only. India results stay behind the login until the advertising rules for
 * Indian market strategy results are checked.
 */
@Controller('strategy-performance/public')
export class PublicStrategyPerformanceController {
  constructor(private readonly performance: StrategyPerformanceService) {}

  @Get()
  @Header('Cache-Control', 'public, max-age=600')
  async overview() {
    const [forex, forexEngine] = await Promise.all([this.performance.forex(), this.performance.forexEngine(true)]);
    return { forex, forexEngine, note: NOTE };
  }
}
