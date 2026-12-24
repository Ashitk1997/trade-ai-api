import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { AuthenticatedRequest } from '../../auth/auth.guard';
import { IndiaGuard } from '../common/india.guard';
import { BacktestExportDto, CreateBacktestDto } from './backtest.dto';
import { BacktestService } from './backtest.service';

/** The page polls while a backtest runs, so only starting one is rate limited. */
@Controller('india/backtests')
@SkipThrottle()
@UseGuards(IndiaGuard)
export class BacktestController {
  constructor(private readonly backtests: BacktestService) {}

  /** Declared before ':id', or 'unit' would be read as an id. */
  @Get('unit')
  async unit(@Req() req: AuthenticatedRequest) {
    return { unit: await this.backtests.unit(req.user.id) };
  }

  @Get()
  list(@Req() req: AuthenticatedRequest) {
    return this.backtests.list(req.user.id);
  }

  @Get(':id')
  get(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.backtests.get(req.user.id, id);
  }

  /** Trades of one strategy on one index; `item` is its position in the backtest's items. */
  @Get(':id/trades/:item')
  trades(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Param('item', ParseIntPipe) item: number) {
    return this.backtests.trades(req.user.id, id, item);
  }

  /** The whole result as a PDF, PNG or CSV (base64 in JSON). */
  @Get(':id/export')
  @SkipThrottle({ default: false })
  export(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Query() query: BacktestExportDto) {
    return this.backtests.export(req.user.id, id, query.format);
  }

  @Post()
  @SkipThrottle({ default: false })
  create(@Req() req: AuthenticatedRequest, @Body() body: CreateBacktestDto) {
    return this.backtests.create(req.user.id, body);
  }

  @Delete(':id')
  remove(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.backtests.remove(req.user.id, id);
  }
}
