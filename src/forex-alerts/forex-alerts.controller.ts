import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { ForexAlertReportService } from './forex-alert-report.service';
import { CreateForexAlertDto, TestForexAlertDto, UpdateForexAlertDto, UpdateForexChannelDto } from './forex-alerts.dto';
import { ForexAlertsService } from './forex-alerts.service';

/** Forex Strategies alerts. The plan decides who may switch alerts on (ForexAlertAccess). */
@Controller('forex-alerts')
@UseGuards(AuthGuard)
export class ForexAlertsController {
  constructor(private readonly alerts: ForexAlertsService, private readonly reports: ForexAlertReportService) {}

  /** The daily report of one IST day (YYYY-MM-DD) as a PNG in base64, with its numbers. */
  @Get('report/:day')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async report(@Req() req: AuthenticatedRequest, @Param('day') day: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) throw new BadRequestException('Pick a day.');
    const { report, png } = await this.reports.png(req.user.id, day);
    const { rows, ...totals } = report;
    return { ...totals, rows: rows.length, png: png.toString('base64'), filename: `forex-alerts-${day}.png` };
  }

  @Get()
  @SkipThrottle()
  overview(@Req() req: AuthenticatedRequest) {
    return this.alerts.overview(req.user.id);
  }

  @Put('channel')
  channel(@Req() req: AuthenticatedRequest, @Body() body: UpdateForexChannelDto) {
    return this.alerts.setChannel(req.user.id, body);
  }

  @Post('settings')
  create(@Req() req: AuthenticatedRequest, @Body() body: CreateForexAlertDto) {
    return this.alerts.create(req.user.id, body);
  }

  @Patch('settings/:id')
  update(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: UpdateForexAlertDto) {
    return this.alerts.update(req.user.id, id, body);
  }

  @Delete('settings/:id')
  remove(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.alerts.remove(req.user.id, id);
  }

  @Post('test')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  test(@Req() req: AuthenticatedRequest, @Body() body: TestForexAlertDto) {
    return this.alerts.test(req.user.id, body);
  }
}
