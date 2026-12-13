import { BadRequestException, Body, Controller, Get, MessageEvent, Post, Query, Req, Sse, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { BacktestReportDto, ChartDataDto, SaveStrategyProfileDto, StrategyLabDto } from './dto/strategy.dto';
import { MetaRpcTickStreamService } from './metarpc-tick-stream.service';
import { StrategiesService } from './strategies.service';
import { Observable } from 'rxjs';
import { RequiresFeature } from '../billing/plan-feature.guard';

@Controller('strategies')
@UseGuards(AuthGuard)
export class StrategiesController {
  constructor(
    private readonly strategies: StrategiesService,
    private readonly tickStreams: MetaRpcTickStreamService,
  ) {}

  @Get('catalog')
  catalog() {
    return this.strategies.catalog();
  }

  @Get('backtest-presets')
  backtestPresets() {
    return this.strategies.backtestPresets();
  }

  @Get('profiles')
  listProfiles(@Req() request: AuthenticatedRequest) {
    return this.strategies.listProfiles(request.user.id);
  }

  @Post('profiles')
  saveProfile(@Req() request: AuthenticatedRequest, @Body() input: SaveStrategyProfileDto) {
    return this.strategies.saveProfile(request.user.id, input);
  }

  @RequiresFeature('backtest')
  @Post('backtest')
  backtest(@Req() request: AuthenticatedRequest, @Body() input: StrategyLabDto) {
    return this.strategies.backtest(request.user.id, input);
  }

  @RequiresFeature('backtest')
  @Post('backtest-report')
  backtestReport(@Req() request: AuthenticatedRequest, @Body() input: BacktestReportDto) {
    return this.strategies.backtestReport(request.user.id, input);
  }

  @Post('chart-data')
  chartData(@Req() request: AuthenticatedRequest, @Body() input: ChartDataDto) {
    return this.strategies.chartData(request.user.id, input);
  }

  @RequiresFeature('backtest')
  @Post('forward-test')
  forwardTest(@Req() request: AuthenticatedRequest, @Body() input: StrategyLabDto) {
    return this.strategies.forwardTest(request.user.id, input);
  }

  @SkipThrottle()
  @Get('tick-stream/mrpc-ws-url')
  mrpcTickWebSocketUrl(
    @Req() request: AuthenticatedRequest,
    @Query('accountId') accountId?: string,
    @Query('symbol') symbol?: string,
  ) {
    const account = accountId?.trim();
    const sym = symbol?.trim();
    if (!account || !sym) {
      throw new BadRequestException('accountId and symbol are required.');
    }
    return this.tickStreams.mrpcTickWebSocketUrl(request.user.id, account, sym);
  }

  @SkipThrottle()
  @Sse('tick-stream')
  streamTicks(
    @Req() request: AuthenticatedRequest,
    @Query('accountId') accountId?: string,
    @Query('symbol') symbol?: string,
  ): Observable<MessageEvent> {
    const account = accountId?.trim();
    const sym = symbol?.trim();
    if (!account || !sym) {
      throw new BadRequestException('accountId and symbol are required.');
    }
    return this.tickStreams.stream(request.user.id, account, sym);
  }
}
