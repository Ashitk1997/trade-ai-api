import { UseInterceptors } from '@nestjs/common';
import { TradingAuditInterceptor } from '../modules/audit/trading-audit.interceptor';
import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { AutoTradeService } from './auto-trade.service';
import { UpdateAutoTradeDto } from './dto/update-auto-trade.dto';
import { TradeJournalService } from './trade-journal.service';
import { StrategyId } from '../strategies/strategy.types';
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

  @RequiresFeature('reports')
  @Get('reports')
  reports(
    @Req() request: AuthenticatedRequest,
    @Query('period') period?: string,
    @Query('usdInr') usdInr?: string,
  ) {
    const range = period === 'week' ? 'week' : 'day';
    const rate = Number(usdInr);
    return this.journal.report(request.user.id, range, Number.isFinite(rate) && rate > 0 ? rate : 84);
  }

  @RequiresFeature('auto_trade', { onlyWhenEnabling: true })
  @Post()
  upsert(@Req() request: AuthenticatedRequest, @Body() input: UpdateAutoTradeDto) {
    return this.autoTrade.upsert(request.user.id, input);
  }
}
