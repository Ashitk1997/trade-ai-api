import { Body, Controller, Get, Param, ParseIntPipe, Put, Query, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AuthGuard, type AuthenticatedRequest } from '../../auth/auth.guard';
import { ExportStocksDto, SaveStockAlertDto, StarStockDto } from './stocks.dto';
import { StocksService } from './stocks.service';

/** Nifty 500 watch and Telegram alerts (Ichimoku Cloud). Alerts only: there is no order route. */
@Controller('india/stocks')
@UseGuards(AuthGuard)
export class StocksController {
  constructor(private readonly stocks: StocksService) {}

  @Get()
  @SkipThrottle()
  overview(@Req() req: AuthenticatedRequest, @Query('timeframe', ParseIntPipe) timeframe: number) {
    return this.stocks.overview(req.user.id, timeframe);
  }

  @Get('export')
  export(@Req() req: AuthenticatedRequest, @Query() query: ExportStocksDto) {
    return this.stocks.export(req.user.id, query);
  }

  @Get('chart/:symbol')
  chart(@Req() req: AuthenticatedRequest, @Param('symbol') symbol: string, @Query('timeframe', ParseIntPipe) timeframe: number) {
    return this.stocks.chart(req.user.id, symbol, timeframe);
  }

  @Put('alerts')
  saveAlert(@Req() req: AuthenticatedRequest, @Body() body: SaveStockAlertDto) {
    return this.stocks.saveAlert(req.user.id, body);
  }

  @Put('stars')
  star(@Req() req: AuthenticatedRequest, @Body() body: StarStockDto) {
    return this.stocks.star(req.user.id, body);
  }
}
