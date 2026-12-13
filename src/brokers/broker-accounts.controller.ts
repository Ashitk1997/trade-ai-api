import { UseInterceptors } from '@nestjs/common';
import { TradingAuditInterceptor } from '../modules/audit/trading-audit.interceptor';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { BrokerAccountService } from './broker-account.service';
import { AccountDailyMinProfitService } from './account-daily-min-profit.service';
import { CreateBrokerAccountDto } from './dto/create-broker-account.dto';
import { UpdateBrokerAccountDto } from './dto/update-broker-account.dto';
import { PlaceOrderDto } from './dto/place-order.dto';
import { PlaceBulkOrdersDto } from './dto/place-bulk-orders.dto';
import { ClosePositionDto } from './dto/close-position.dto';
import { CancelPendingBulkDto } from './dto/cancel-pending-bulk.dto';
import { ClosePositionsBulkDto } from './dto/close-positions-bulk.dto';
import { ManualProfitProtectBulkDto } from './dto/manual-profit-protect-bulk.dto';
import { ModifyOrderDto } from './dto/modify-order.dto';
import { ModifyPositionsBulkDto } from './dto/modify-positions-bulk.dto';
import { RequiresFeature } from '../billing/plan-feature.guard';

@UseInterceptors(TradingAuditInterceptor)
@Controller('brokers/accounts')
@UseGuards(AuthGuard)
export class BrokerAccountsController {
  constructor(
    private readonly accounts: BrokerAccountService,
    private readonly dailyMinProfit: AccountDailyMinProfitService,
  ) {}

  @Post()
  create(@Req() request: AuthenticatedRequest, @Body() input: CreateBrokerAccountDto) {
    return this.accounts.create(request.user.id, input);
  }

  @Get()
  list(@Req() request: AuthenticatedRequest, @Query('refresh') refresh?: string) {
    return this.accounts.list(request.user.id, { refresh: refresh !== 'false' });
  }

  /** Per-account IST-day P&L where daily min profit is configured (all TradeAI trade sources). */
  @Get('daily-min-profit-pnl')
  dailyMinProfitPnl(@Req() request: AuthenticatedRequest) {
    return this.dailyMinProfit.snapshotOwner(request.user.id).then((accounts) => ({ accounts }));
  }

  @Patch(':accountId')
  update(
    @Req() request: AuthenticatedRequest,
    @Param('accountId') accountId: string,
    @Body() input: UpdateBrokerAccountDto,
  ) {
    return this.accounts.update(request.user.id, accountId, input);
  }

  @SkipThrottle()
  @Get('open-positions')
  openPositions(@Req() request: AuthenticatedRequest) {
    return this.accounts.listOpenPositions(request.user.id, undefined, {
      ownerEmail: request.user.email,
    });
  }

  @SkipThrottle()
  @Get('pending-orders')
  pendingOrders(@Req() request: AuthenticatedRequest) {
    return this.accounts.listPendingOrders(request.user.id, undefined, {
      ownerEmail: request.user.email,
    });
  }

  @Get('trade-history')
  tradeHistory(
    @Req() request: AuthenticatedRequest,
    @Query('pageSize') pageSize?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('accountId') accountId?: string,
  ) {
    const size = pageSize ? Number(pageSize) : undefined;
    return this.accounts.listTradeHistory(request.user.id, accountId?.trim() || undefined, {
      ownerEmail: request.user.email,
      pageSize: Number.isFinite(size) ? size : undefined,
      fromIst: from?.trim(),
      toIst: to?.trim(),
    });
  }

  @RequiresFeature('multi_trade')
  @Post('orders/bulk')
  placeOrdersBulk(@Req() request: AuthenticatedRequest, @Body() input: PlaceBulkOrdersDto) {
    return this.accounts.placeOrdersBulk(request.user.id, input);
  }

  @Post('close-positions/bulk')
  closePositionsBulk(@Req() request: AuthenticatedRequest, @Body() input: ClosePositionsBulkDto) {
    return this.accounts.closePositionsBulk(request.user.id, input);
  }

  @Post('cancel-pending/bulk')
  cancelPendingBulk(@Req() request: AuthenticatedRequest, @Body() input: CancelPendingBulkDto) {
    return this.accounts.cancelPendingOrdersBulk(request.user.id, input);
  }

  @Get('manual-profit-protect')
  listManualProfitProtect(@Req() request: AuthenticatedRequest) {
    return this.accounts.listManualProfitProtect(request.user.id);
  }

  @Patch('manual-profit-protect/bulk')
  setManualProfitProtectBulk(@Req() request: AuthenticatedRequest, @Body() input: ManualProfitProtectBulkDto) {
    return this.accounts.setManualProfitProtectBulk(request.user.id, input);
  }

  @Post('modify-positions/bulk')
  modifyPositionsBulk(@Req() request: AuthenticatedRequest, @Body() input: ModifyPositionsBulkDto) {
    return this.accounts.modifyPositionsBulk(request.user.id, input);
  }

  @Post(':accountId/connect')
  connect(@Req() request: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.accounts.connect(request.user.id, accountId);
  }

  @Get(':accountId/status')
  status(@Req() request: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.accounts.getStatus(request.user.id, accountId);
  }

  @SkipThrottle()
  @Get(':accountId/symbol-quote')
  symbolQuote(
    @Req() request: AuthenticatedRequest,
    @Param('accountId') accountId: string,
    @Query('symbol') symbol?: string,
  ) {
    const sym = symbol?.trim();
    if (!sym) {
      throw new BadRequestException('symbol is required.');
    }
    return this.accounts.symbolQuote(request.user.id, accountId, sym);
  }

  @SkipThrottle()
  @Get(':accountId/positions')
  accountPositions(@Req() request: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.accounts.listOpenPositions(request.user.id, accountId, {
      ownerEmail: request.user.email,
    });
  }

  @SkipThrottle()
  @Get(':accountId/pending-orders')
  accountPendingOrders(@Req() request: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.accounts.listPendingOrders(request.user.id, accountId, {
      ownerEmail: request.user.email,
    });
  }

  @Delete(':accountId/pending-orders')
  cancelAccountPendingOrders(@Req() request: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.accounts.cancelPendingOrders(request.user.id, accountId);
  }

  @Post(':accountId/disconnect')
  disconnect(@Req() request: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.accounts.disconnect(request.user.id, accountId);
  }

  @Delete(':accountId')
  remove(@Req() request: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.accounts.remove(request.user.id, accountId);
  }

  @Post(':accountId/orders')
  placeOrder(
    @Req() request: AuthenticatedRequest,
    @Param('accountId') accountId: string,
    @Body() input: PlaceOrderDto,
  ) {
    return this.accounts.placeOrder(request.user.id, accountId, input);
  }

  @Post(':accountId/close-position')
  closePosition(
    @Req() request: AuthenticatedRequest,
    @Param('accountId') accountId: string,
    @Body() input: ClosePositionDto,
  ) {
    return this.accounts.closePosition(request.user.id, accountId, input);
  }

  @Post(':accountId/modify-order')
  modifyOrder(
    @Req() request: AuthenticatedRequest,
    @Param('accountId') accountId: string,
    @Body() input: ModifyOrderDto,
  ) {
    return this.accounts.modifyOrder(request.user.id, accountId, input);
  }
}