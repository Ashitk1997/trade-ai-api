import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { AdminGuard } from '../auth/admin.guard';
import { NewsCalendarQueryDto } from './dto/news-calendar-query.dto';
import { UpdateNewsRiskSettingsDto } from './dto/update-news-risk-settings.dto';
import { NewsCalendarService } from './news-calendar.service';
import { NewsRiskFilterService } from './news-risk-filter.service';
import { NewsSyncService } from './news-sync.service';
import { NewsImpactService } from './news-impact.service';
import { NewsHistoricalService } from './news-historical.service';
import { NewsBacktestService } from './news-backtest.service';
import { NewsDynamicConfigService } from './news-dynamic-config.service';
import { UpdateNewsGlobalConfigDto } from './dto/update-news-global-config.dto';
import { NewsNotificationService } from './news-notification.service';

@Controller('news')
@UseGuards(AuthGuard)
export class NewsController {
  constructor(
    private readonly calendar: NewsCalendarService,
    private readonly risk: NewsRiskFilterService,
    private readonly sync: NewsSyncService,
    private readonly impact: NewsImpactService,
    private readonly snapshots: NewsHistoricalService,
    private readonly backtest: NewsBacktestService,
    private readonly platformConfig: NewsDynamicConfigService,
    private readonly newsNotify: NewsNotificationService,
  ) {}

  @Get('config')
  platformSettings() {
    return this.platformConfig.get();
  }

  @Patch('config')
  @UseGuards(AdminGuard)
  patchPlatformSettings(@Body() body: UpdateNewsGlobalConfigDto) {
    return this.platformConfig.update(body as Record<string, unknown>);
  }

  @Post('risk/settings/reset-defaults')
  resetRiskDefaults(@Req() request: AuthenticatedRequest) {
    return this.risk.resetToPlatformDefaults(request.user.id);
  }

  @Get('backtest/summary')
  async backtestSummary(@Query('days') days?: string) {
    const d = Number(days);
    const fallback = await this.platformConfig.backtestDefaultDays();
    return this.backtest.summary(Number.isFinite(d) && d > 0 ? d : fallback);
  }

  @Get('snapshots')
  snapshotList(@Query('page') page?: string, @Query('limit') limit?: string) {
    const p = Number(page);
    const l = Number(limit);
    return this.snapshots.list(Number.isFinite(p) && p > 0 ? p : 1, Number.isFinite(l) && l > 0 ? l : 30);
  }

  @Get('snapshots/:eventId')
  snapshotById(@Param('eventId') eventId: string) {
    return this.snapshots.byEventId(eventId);
  }

  @Get('impact/latest')
  impactLatest(@Query('page') page?: string, @Query('limit') limit?: string) {
    const p = Number(page);
    const l = Number(limit);
    return this.impact.listLatest(Number.isFinite(p) && p > 0 ? p : 1, Number.isFinite(l) && l > 0 ? l : 20);
  }

  @Get('impact/history')
  impactHistory(@Query('days') days?: string, @Query('page') page?: string, @Query('limit') limit?: string) {
    const d = Number(days);
    const p = Number(page);
    const l = Number(limit);
    return this.impact.listHistory(Number.isFinite(d) && d > 0 ? d : 14, Number.isFinite(p) && p > 0 ? p : 1, Number.isFinite(l) && l > 0 ? l : 30);
  }

  @Get('impact/:eventId')
  impactByEvent(@Param('eventId') eventId: string) {
    return this.impact.getByEventId(eventId);
  }

  @Get('calendar')
  list(@Query() query: NewsCalendarQueryDto) {
    return this.calendar.list({
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      importance: query.importance,
      status: query.status,
      search: query.search,
      page: query.page,
      limit: query.limit,
    });
  }

  @Get('calendar/today')
  today() {
    return this.calendar.today();
  }

  @Get('calendar/upcoming')
  upcoming(@Query('days') days?: string) {
    const d = Number(days);
    return this.calendar.upcoming(Number.isFinite(d) && d > 0 ? d : 7);
  }

  @Get('calendar/history')
  history(@Query('days') days?: string) {
    const d = Number(days);
    return this.calendar.history(Number.isFinite(d) && d > 0 ? d : 14);
  }

  @Get('calendar/:eventId')
  byId(@Param('eventId') eventId: string) {
    return this.calendar.byId(eventId);
  }

  @Get('risk/status')
  riskStatus(@Req() request: AuthenticatedRequest) {
    return this.risk.riskStatus(request.user.id);
  }

  @Get('risk/settings')
  riskSettings(@Req() request: AuthenticatedRequest) {
    return this.risk.settingsForOwner(request.user.id);
  }

  @Patch('risk/settings')
  patchRiskSettings(@Req() request: AuthenticatedRequest, @Body() body: UpdateNewsRiskSettingsDto) {
    const patch: Record<string, unknown> = { ...body };
    if (body.manualOverrideUntil) {
      patch.manualOverrideUntil = new Date(body.manualOverrideUntil);
    }
    return this.risk.updateSettings(request.user.id, patch);
  }

  @Get('provider/status')
  providerStatus() {
    return this.sync.providerStatus();
  }

  @Post('provider/sync')
  async syncProvider() {
    return this.sync.syncNow();
  }

  @Post('telegram/test')
  testTelegram(@Req() request: AuthenticatedRequest) {
    return this.newsNotify.sendTest(request.user.id);
  }
}