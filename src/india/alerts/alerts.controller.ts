import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { AuthGuard, type AuthenticatedRequest } from '../../auth/auth.guard';
import { CreateAlertSettingDto, TestAlertDto, UpdateAlertChannelDto, UpdateAlertSettingDto } from './alerts.dto';
import { AlertReportService } from './alert-report.service';
import { AlertsService } from './alerts.service';

/**
 * India Index Strategies: Telegram alerts only, no orders and no broker account. A normal login (not IndiaGuard), so
 * customers who had the India candlestick screen keep it; the plan decides who may switch alerts on.
 */
@Controller('india/alerts')
@UseGuards(AuthGuard)
export class AlertsController {
  constructor(private readonly alerts: AlertsService, private readonly reports: AlertReportService) {}

  /** The daily report of one IST day (YYYY-MM-DD) as a PNG in base64, with its numbers. */
  @Get('report/:day')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async report(@Req() req: AuthenticatedRequest, @Param('day') day: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
      throw new BadRequestException('Pick a day.');
    }
    const { report, png } = await this.reports.png(req.user.id, day);
    const { rows, ...totals } = report;
    return { ...totals, rows: rows.length, png: png.toString('base64'), filename: `india-alerts-${day}.png` };
  }

  @Get()
  @SkipThrottle()
  overview(@Req() req: AuthenticatedRequest) {
    return this.alerts.overview(req.user.id);
  }

  @Put('channel')
  channel(@Req() req: AuthenticatedRequest, @Body() body: UpdateAlertChannelDto) {
    return this.alerts.setChannel(req.user.id, body.telegramChatId);
  }

  @Post('settings')
  create(@Req() req: AuthenticatedRequest, @Body() body: CreateAlertSettingDto) {
    return this.alerts.create(req.user.id, body);
  }

  @Patch('settings/:id')
  update(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: UpdateAlertSettingDto) {
    return this.alerts.update(req.user.id, id, body);
  }

  @Delete('settings/:id')
  remove(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.alerts.remove(req.user.id, id);
  }

  @Post('test')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  test(@Req() req: AuthenticatedRequest, @Body() body: TestAlertDto) {
    return this.alerts.test(req.user.id, body);
  }
}
