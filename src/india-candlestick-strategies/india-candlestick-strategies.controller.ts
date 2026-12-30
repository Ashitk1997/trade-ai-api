import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { StrategyAccessService } from '../access/strategy-access.service';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { IndiaCandlestickStrategiesService } from './india-candlestick-strategies.service';
import {
  assertIndiaCandlestickStrategyId,
  IndiaCandlestickBacktestDto,
  UpstoxConnectDto,
  UpsertIndiaCandlestickConfigDto,
} from './dto/india-candlestick-strategies.dto';
import { CANDLESTICK_STRATEGY_IDS } from '../candlestick-strategies/candlestick-strategy.types';
import { UpstoxConnectionService } from './upstox/upstox-connection.service';
import { RequiresFeature } from '../billing/plan-feature.guard';

@Controller('india-candlestick-strategies')
@UseGuards(AuthGuard)
export class IndiaCandlestickStrategiesController {
  constructor(
    private readonly service: IndiaCandlestickStrategiesService,
    private readonly upstox: UpstoxConnectionService,
    private readonly rules: StrategyAccessService,
  ) {}

  @Get('upstox/status')
  upstoxStatus(@Req() req: AuthenticatedRequest) {
    return this.upstox.status(req.user.id);
  }

  @RequiresFeature('india_candlestick')
  @Post('upstox/connect')
  upstoxConnect(@Req() req: AuthenticatedRequest, @Body() body: UpstoxConnectDto) {
    return this.upstox.connect(req.user.id, body.accessToken);
  }

  @Post('upstox/disconnect')
  upstoxDisconnect(@Req() req: AuthenticatedRequest) {
    return this.upstox.disconnect(req.user.id);
  }

  @Get()
  async list(@Req() req: AuthenticatedRequest) {
    const { allows } = await this.rules.of(req.user.id);
    return this.service.listStrategies().filter(({ id }) => allows('INDIA', id));
  }

  @Get('combined/performance')
  combinedPerformance(@Req() req: AuthenticatedRequest) {
    return this.service.getCombinedPerformance(req.user.id);
  }

  @Get('overview')
  async overview(@Req() req: AuthenticatedRequest) {
    const ownerId = req.user.id;
    const { allows } = await this.rules.of(ownerId);
    const strategies = await Promise.all(
      CANDLESTICK_STRATEGY_IDS.filter((id) => allows('INDIA', id)).map((strategyId) => this.service.getStrategy(ownerId, strategyId)),
    );
    const combined = await this.service.getCombinedPerformance(ownerId);
    const upstox = await this.upstox.status(ownerId);
    return { upstox, combined: combined.combined, strategies };
  }

  @Get(':strategyId')
  getOne(@Req() req: AuthenticatedRequest, @Param('strategyId') strategyId: string) {
    return this.service.getStrategy(req.user.id, this.parseId(strategyId));
  }

  @Get(':strategyId/config')
  getConfig(@Req() req: AuthenticatedRequest, @Param('strategyId') strategyId: string) {
    return this.service.getConfig(req.user.id, this.parseId(strategyId));
  }

  @RequiresFeature('india_candlestick', { onlyWhenEnabling: true })
  @Put(':strategyId/config')
  putConfig(
    @Req() req: AuthenticatedRequest,
    @Param('strategyId') strategyId: string,
    @Body() body: UpsertIndiaCandlestickConfigDto,
  ) {
    return this.service.upsertConfig(req.user.id, this.parseId(strategyId), body);
  }

  @RequiresFeature('india_candlestick')
  @Post(':strategyId/backtest')
  async backtest(
    @Req() req: AuthenticatedRequest,
    @Param('strategyId') strategyId: string,
    @Body() body: IndiaCandlestickBacktestDto,
  ) {
    await this.rules.assertStrategy(req.user.id, 'INDIA', this.parseId(strategyId));
    return this.service.runBacktest(req.user.id, this.parseId(strategyId), body);
  }

  @Get(':strategyId/signals')
  signals(
    @Req() req: AuthenticatedRequest,
    @Param('strategyId') strategyId: string,
    @Query('limit') limit = '50',
  ) {
    return this.service.listSignals(req.user.id, this.parseId(strategyId), Number(limit) || 50);
  }

  private parseId(id: string) {
    try {
      return assertIndiaCandlestickStrategyId(id);
    } catch {
      throw new BadRequestException(`Unknown strategy: ${id}`);
    }
  }
}