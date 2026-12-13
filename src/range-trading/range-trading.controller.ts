import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { RangeBacktestDto, UpsertRangeStrategyConfigDto } from './dto/range-trading.dto';
import { RangeTradingService } from './range-trading.service';

@Controller('range-trading')
@UseGuards(AuthGuard)
export class RangeTradingController {
  constructor(private readonly rangeTrading: RangeTradingService) {}

  @Get('config')
  getConfig(@Req() req: AuthenticatedRequest) {
    return this.rangeTrading.getConfig(req.user.id);
  }

  @Put('config')
  upsertConfig(@Req() req: AuthenticatedRequest, @Body() body: UpsertRangeStrategyConfigDto) {
    return this.rangeTrading.upsertConfig(req.user.id, body);
  }

  @Get('dashboard/:accountId')
  dashboard(@Req() req: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.rangeTrading.dashboard(req.user.id, accountId);
  }

  @Get('zones/active')
  activeZone(
    @Req() req: AuthenticatedRequest,
    @Query('symbol') symbol = 'XAUUSD',
  ) {
    return this.rangeTrading.activeZone(req.user.id, symbol);
  }

  @Get('signals')
  listSignals(
    @Req() req: AuthenticatedRequest,
    @Query('symbol') symbol = 'XAUUSD',
    @Query('limit') limit = '50',
  ) {
    return this.rangeTrading.listSignals(req.user.id, symbol, Number(limit) || 50);
  }

  @Post('backtest')
  backtest(@Req() req: AuthenticatedRequest, @Body() body: RangeBacktestDto) {
    return this.rangeTrading.runBacktest(req.user.id, body);
  }

  @Get('trades')
  listTrades(
    @Req() req: AuthenticatedRequest,
    @Query('symbol') symbol = 'XAUUSD',
    @Query('limit') limit = '50',
  ) {
    return this.rangeTrading.listTrades(req.user.id, symbol, Number(limit) || 50);
  }

  @Get('backtests')
  listBacktests(@Req() req: AuthenticatedRequest, @Query('limit') limit = '10') {
    return this.rangeTrading.listBacktests(req.user.id, Number(limit) || 10);
  }

  @Get('execution-logs')
  listLogs(
    @Req() req: AuthenticatedRequest,
    @Query('symbol') symbol = 'XAUUSD',
    @Query('limit') limit = '100',
  ) {
    return this.rangeTrading.listExecutionLogs(req.user.id, symbol, Number(limit) || 100);
  }
}
