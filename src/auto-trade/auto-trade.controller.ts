import { UseInterceptors } from '@nestjs/common';
import { TradingAuditInterceptor } from '../modules/audit/trading-audit.interceptor';
import { BadRequestException, Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { AutoTradeService } from './auto-trade.service';
import { UpdateAutoTradeDto } from './dto/update-auto-trade.dto';
import { TradeJournalService } from './trade-journal.service';
import { usdInrRate } from '../usd-inr/usd-inr';
import { StrategyId } from '../strategies/strategy.types';
import { readPeriod } from '../strategy-performance/performance-period';
import { RequiresFeature } from '../billing/plan-feature.guard';

@UseInterceptors(TradingAuditInterceptor)
@Controller('auto-trade')
@UseGuards(AuthGuard)
@SkipThrottle()
export class AutoTradeController {
  constructor(
    private readonly autoTrade: AutoTradeService,
    private readonly journal: TradeJournalService,
  ) {}

  @Get()
  list(@Req() request: AuthenticatedRequest) {
    return this.autoTrade.list(request.user.id);
  }

  /** Lightweight poll for Telegram counts, watches, and engine log (no MT5 snapshot). */
  @Get('telegram-sync')
  telegramSync(@Req() request: AuthenticatedRequest, @Query('accountId') accountId?: string) {
    return this.autoTrade.telegramSyncSnapshot(request.user.id, accountId?.trim());
  }

  @Get('telegram-alerts')
  telegramAlerts(
    @Req() request: AuthenticatedRequest,
    @Query('day') day?: string,
    @Query('strategyId') strategyId?: string,
  ) {
    return this.autoTrade.listTelegramAlerts(request.user.id, {
      dayKey: day?.trim(),
      strategyId: strategyId?.trim() as StrategyId | undefined,
    });
  }

  /** Dashboard: win rate and net pips per strategy, over the user's own closed trades: the last `days`, or `from` to `to` (IST days). */
  @Get('strategy-results')
  strategyResults(@Req() request: AuthenticatedRequest, @Query('days') days?: string, @Query('from') from?: string, @Query('to') to?: string) {
    if (from || to) {
      const period = readPeriod(from, to);
      if (!period) throw new BadRequestException('Give both dates as YYYY-MM-DD, the start first.');
      return this.journal.resultsBetween(request.user.id, period.from, period.to);
    }
    const count = Math.floor(Number(days));
    return this.journal.results(request.user.id, count >= 1 ? Math.min(365, count) : 30);
  }

  @RequiresFeature('reports')
  @Get('reports')
  async reports(@Req() request: AuthenticatedRequest, @Query('period') period?: string) {
    const range = period === 'week' ? 'week' : 'day';
    // Older apps send a fixed `usdInr`; the live rate is used for all.
    return this.journal.report(request.user.id, range, await usdInrRate());
  }

  @RequiresFeature('auto_trade', { onlyWhenEnabling: true })
  @Post()
  upsert(@Req() request: AuthenticatedRequest, @Body() input: UpdateAutoTradeDto) {
    return this.autoTrade.upsert(request.user.id, input);
  }
}
