import { Controller, Delete, Get, Post, Query, Sse, UseGuards, Req } from '@nestjs/common';
import { Observable, interval, map, mergeMap, startWith } from 'rxjs';
import { AuthGuard, AuthenticatedRequest } from '../../auth/auth.guard';
import { AlertsService } from './alerts.service';
import { AlertOutcomeService } from './alert-outcome.service';
import { AlertPerformanceService } from './alert-performance.service';
import { parseAlertFilter } from './alert-result.util';
import { RequiresFeature } from '../../billing/plan-feature.guard';

@Controller('fusion-agent/alerts')
@UseGuards(AuthGuard)
export class FusionAgentAlertsController {
  constructor(
    private readonly alerts: AlertsService,
    private readonly outcomes: AlertOutcomeService,
    private readonly results: AlertPerformanceService,
  ) {}

  @Post('refresh-outcomes')
  refreshOutcomes() {
    return this.outcomes.refreshTradeOutcomes(50).then((updated) => ({ updated }));
  }

  @Get()
  list(
    @Req() request: AuthenticatedRequest,
    @Query('limit') limit?: string,
    @Query('symbol') symbol?: string,
    @Query('days') days?: string,
    @Query('timeframe') timeframe?: string,
    @Query('side') side?: string,
  ) {
    const rows = Math.min(500, Math.max(1, Math.floor(Number(limit)) || 50));
    return this.alerts.list(request.user.id, rows, symbol, parseAlertFilter({ days, timeframe, side }));
  }

  /** P&L and win rate: real MT5 trades and the alerts themselves. */
  @Get('performance')
  performance(
    @Req() request: AuthenticatedRequest,
    @Query('days') days?: string,
    @Query('timeframe') timeframe?: string,
    @Query('side') side?: string,
  ) {
    return this.results.performance(request.user.id, parseAlertFilter({ days, timeframe, side }));
  }

  @RequiresFeature('fusion_agent')
  @Post('run')
  runNow(@Req() request: AuthenticatedRequest) {
    return this.alerts.runPipeline(request.user.id);
  }

  @Post('cleanup-duplicates')
  cleanupDuplicates() {
    return this.alerts.cleanupDuplicates().then((removed) => ({ removed }));
  }

  @Delete()
  deleteAll(@Req() request: AuthenticatedRequest) {
    return this.alerts.deleteAll(request.user.id).then((deleted) => ({ deleted }));
  }

  @Sse('stream')
  stream(@Req() request: AuthenticatedRequest): Observable<{ data: string }> {
    const ownerId = request.user.id;
    return interval(15_000).pipe(
      startWith(0),
      mergeMap(() => this.alerts.list(ownerId, 5)),
      map((data) => ({ data: JSON.stringify(data) })),
    );
  }
}