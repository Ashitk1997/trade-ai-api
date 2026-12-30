import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards, BadRequestException } from '@nestjs/common';
import { StrategyAccessService } from '../access/strategy-access.service';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { CandlestickStrategiesService, isCandlestickStrategyId } from './candlestick-strategies.service';
import { CandlestickBacktestDto, UpsertCandlestickConfigDto } from './dto/candlestick-strategies.dto';
import { RequiresFeature } from '../billing/plan-feature.guard';

@Controller('candlestick-strategies')
@UseGuards(AuthGuard)
export class CandlestickStrategiesController {
  constructor(private readonly service: CandlestickStrategiesService, private readonly rules: StrategyAccessService) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest) {
    const { allows } = await this.rules.of(req.user.id);
    return this.service.listStrategies().filter(({ id }) => allows('FOREX', id));
  }

  @Get('combined/performance')
  combinedPerformance(@Req() req: AuthenticatedRequest) {
    return this.service.getCombinedPerformance(req.user.id);
  }

  @Get('combined/daily-report')
  combinedDailyReport(@Req() req: AuthenticatedRequest, @Query('day') day?: string) {
    return this.service.getCombinedDailyReport(req.user.id, day);
  }

  @Get(':strategyId')
  getOne(@Req() req: AuthenticatedRequest, @Param('strategyId') strategyId: string) {
    return this.service.getStrategy(req.user.id, this.parseId(strategyId));
  }

  @Get(':strategyId/config')
  getConfig(@Req() req: AuthenticatedRequest, @Param('strategyId') strategyId: string) {
    return this.service.getConfig(req.user.id, this.parseId(strategyId));
  }

  @RequiresFeature('candlestick', { onlyWhenEnabling: true })
  @Put(':strategyId/config')
  putConfig(
    @Req() req: AuthenticatedRequest,
    @Param('strategyId') strategyId: string,
    @Body() body: UpsertCandlestickConfigDto,
  ) {
    return this.service.upsertConfig(req.user.id, this.parseId(strategyId), body);
  }

  @Get(':strategyId/signals')
  signals(
    @Req() req: AuthenticatedRequest,
    @Param('strategyId') strategyId: string,
    @Query('limit') limit = '50',
  ) {
    return this.service.listSignals(req.user.id, this.parseId(strategyId), Number(limit) || 50);
  }

  @Get(':strategyId/performance')
  performance(@Req() req: AuthenticatedRequest, @Param('strategyId') strategyId: string) {
    return this.service.getPerformance(req.user.id, this.parseId(strategyId));
  }

  @Get(':strategyId/daily-report')
  dailyReport(
    @Req() req: AuthenticatedRequest,
    @Param('strategyId') strategyId: string,
    @Query('day') day?: string,
  ) {
    return this.service.getDailyReport(req.user.id, this.parseId(strategyId), day);
  }

  @RequiresFeature('candlestick')
  @Post(':strategyId/backtest')
  async backtest(
    @Req() req: AuthenticatedRequest,
    @Param('strategyId') strategyId: string,
    @Body() body: CandlestickBacktestDto,
  ) {
    await this.rules.assertStrategy(req.user.id, 'FOREX', this.parseId(strategyId));
    return this.service.runBacktest(req.user.id, this.parseId(strategyId), body);
  }

  private parseId(id: string) {
    if (!isCandlestickStrategyId(id)) throw new BadRequestException(`Unknown strategy: ${id}`);
    return id;
  }
}