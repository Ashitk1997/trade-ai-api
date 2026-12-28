import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { AuthenticatedRequest } from '../../auth/auth.guard';
import { isPlatformStaff } from '../../users/user-role';
import { TradingAuditInterceptor } from '../../modules/audit/trading-audit.interceptor';
import { IndiaGuard } from '../common/india.guard';
import { AccountsService } from './accounts.service';
import {
  CancelWaitingDto, ClosePositionsDto, ConnectAccountDto, PositionExportDto, PositionHistoryDto, PositionTelegramDto, CreateDeploymentDto, FinishLoginDto,
  LiveLimitsDto, StartLoginDto, TestOrderDto, UpdateDeploymentDto,
} from './dto';
import { OrderTestService } from './order-test.service';
import { PositionReportService } from './position-report.service';
import { TradingService } from './trading.service';

/** The page refreshes every 3 seconds, so only the broker login is rate limited. */
@Controller('india')
@SkipThrottle()
@UseGuards(IndiaGuard)
@UseInterceptors(TradingAuditInterceptor)
export class TradingController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly trading: TradingService,
    private readonly reports: PositionReportService,
    private readonly orderTest: OrderTestService,
  ) {}

  @Get('overview')
  overview(@Req() req: AuthenticatedRequest) {
    return this.trading.overview(req.user.id, isPlatformStaff(req.user.role));
  }

  @Post('account')
  @SkipThrottle({ default: false })
  connect(@Req() req: AuthenticatedRequest, @Body() body: ConnectAccountDto) {
    return this.accounts.connect(req.user.id, body);
  }

  @Post('account/login')
  @SkipThrottle({ default: false })
  startLogin(@Req() req: AuthenticatedRequest, @Body() body: StartLoginDto) {
    return this.accounts.startLogin(req.user.id, body);
  }

  @Post('account/login/finish')
  @SkipThrottle({ default: false })
  finishLogin(@Req() req: AuthenticatedRequest, @Body() body: FinishLoginDto) {
    return this.accounts.finishLogin(req.user.id, body);
  }

  @Patch('account/live')
  setLiveLimits(@Req() req: AuthenticatedRequest, @Body() body: LiveLimitsDto) {
    return this.accounts.setLiveLimits(req.user.id, body);
  }

  /** Sends one real order far below the market and cancels it; answers with what worked and what did not. */
  @Post('account/test-order')
  @SkipThrottle({ default: false })
  testOrder(@Req() req: AuthenticatedRequest, @Body() body: TestOrderDto) {
    return this.orderTest.run(req.user.id, body);
  }

  @Delete('account')
  disconnect(@Req() req: AuthenticatedRequest) {
    return this.accounts.disconnect(req.user.id);
  }

  @Post('deployments')
  create(@Req() req: AuthenticatedRequest, @Body() body: CreateDeploymentDto) {
    return this.trading.create(req.user.id, body, isPlatformStaff(req.user.role));
  }

  @Patch('deployments/:id')
  update(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: UpdateDeploymentDto) {
    return this.trading.update(req.user.id, id, body, isPlatformStaff(req.user.role));
  }

  @Delete('deployments/:id')
  remove(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.trading.remove(req.user.id, id);
  }

  @Post('trades/:id/close')
  close(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.trading.requestClose(req.user.id, id);
  }

  /** Cancels one setup waiting for entry. */
  @Post('trades/:id/cancel')
  cancelWaiting(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.trading.cancelWaitingSetups(req.user.id, { id });
  }

  /** Cancels every setup waiting for entry (on the paper/live filter). */
  @Post('positions/cancel-waiting')
  cancelAllWaiting(@Req() req: AuthenticatedRequest, @Body() body: CancelWaitingDto) {
    return this.trading.cancelWaitingSetups(req.user.id, { mode: body.mode });
  }

  @Get('positions')
  positions(@Req() req: AuthenticatedRequest) {
    return this.trading.positions(req.user.id);
  }

  @Get('positions/history')
  positionHistory(@Req() req: AuthenticatedRequest, @Query() query: PositionHistoryDto) {
    return this.trading.positionHistory(req.user.id, query);
  }

  /** The filtered history as a PDF or CSV (base64 in JSON). */
  @Get('positions/history/export')
  @SkipThrottle({ default: false })
  exportHistory(@Req() req: AuthenticatedRequest, @Query() query: PositionExportDto) {
    return this.reports.export(req.user.id, query);
  }

  /** The user's own Telegram chats a report can go to. */
  @Get('positions/report-chats')
  reportChats(@Req() req: AuthenticatedRequest) {
    return this.reports.chats(req.user.id);
  }

  @Post('positions/history/telegram')
  @SkipThrottle({ default: false })
  sendHistory(@Req() req: AuthenticatedRequest, @Body() body: PositionTelegramDto) {
    return this.reports.sendToTelegram(req.user.id, body);
  }

  @Post('positions/close')
  closePositions(@Req() req: AuthenticatedRequest, @Body() body: ClosePositionsDto) {
    return this.trading.closePositions(req.user.id, body.which, body.mode);
  }

  @Post('stop-all')
  stopAll(@Req() req: AuthenticatedRequest) {
    return this.trading.stopAll(req.user.id);
  }
}
