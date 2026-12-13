import { Controller, Delete, Get, Post, Query, Sse, UseGuards, Req } from '@nestjs/common';
import { Observable, interval, map, mergeMap, startWith } from 'rxjs';
import { AuthGuard, AuthenticatedRequest } from '../../auth/auth.guard';
import { AlertsService } from './alerts.service';
import { DailyReportService } from './daily-report.service';
import { AlertOutcomeService } from './alert-outcome.service';
import { RequiresFeature } from '../../billing/plan-feature.guard';

@Controller('fusion-agent/alerts')
@UseGuards(AuthGuard)
export class FusionAgentAlertsController {
  constructor(
    private readonly alerts: AlertsService,
    private readonly dailyReport: DailyReportService,
    private readonly outcomes: AlertOutcomeService,
  ) {}

  @Post('refresh-outcomes')
  refreshOutcomes() {
    return this.outcomes.refreshTradeOutcomes(50).then((updated) => ({ updated }));
  }

  @Get()
  list(@Req() request: AuthenticatedRequest, @Query('limit') limit?: string, @Query('symbol') symbol?: string) {
    return this.alerts.list(request.user.id, limit ? Number(limit) : 50, symbol);
  }

  @RequiresFeature('fusion_agent')
  @Post('run')
  runNow(@Req() request: AuthenticatedRequest) {
    return this.alerts.runPipeline(request.user.id);
  }

  @Post('daily-report')
  dailyReportNow(@Query('force') force?: string) {
    return this.dailyReport.sendYesterdayReport(force === 'true' || force === '1');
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