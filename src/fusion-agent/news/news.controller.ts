import { Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard';
import type { AuthenticatedRequest } from '../../auth/auth.guard';
import { NewsService } from './news.service';
import { CalendarService } from './calendar.service';
import { IntelCautionService } from './intel-caution.service';

@Controller('fusion-agent/news')
@UseGuards(AuthGuard)
export class FusionAgentNewsController {
  constructor(
    private readonly news: NewsService,
    private readonly calendar: CalendarService,
    private readonly intelCaution: IntelCautionService,
  ) {}

  @Get()
  feed(@Query('limit') limit?: string, @Query('symbol') symbol?: string) {
    return this.news.list(limit ? Number(limit) : 80, symbol);
  }

  @Post('poll')
  pollNow() {
    return this.news.pollAndAlert();
  }

  @Get('calendar')
  calendarFeed(@Query('limit') limit?: string, @Query('upcoming') upcoming?: string) {
    const upcomingOnly = upcoming !== '0' && upcoming !== 'false';
    return this.calendar.listUpcoming(limit ? Number(limit) : 20, upcomingOnly);
  }

  @Post('calendar/sync')
  syncCalendar() {
    return this.calendar.syncWeek(true);
  }

  /** News + calendar + ATR range — direction lean & caution for INTEL tab. */
  @Get('caution')
  caution(@Query('symbol') symbol?: string) {
    return this.intelCaution.forSymbol(symbol);
  }

  @Post('caution/telegram')
  cautionTelegram(@Req() request: AuthenticatedRequest) {
    return this.intelCaution.broadcastTelegramForOwner(request.user.id, true);
  }
}