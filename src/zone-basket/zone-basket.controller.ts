import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ZoneBasketScanDto } from './dto/zone-basket-scan.dto';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { RangeTradingService } from '../range-trading/range-trading.service';
import { ZoneBasketService } from './zone-basket.service';

@Controller('zone-basket')
@UseGuards(AuthGuard)
export class ZoneBasketController {
  constructor(
    private readonly zoneBasket: ZoneBasketService,
    private readonly rangeTrading: RangeTradingService,
  ) {}

  @Get('dashboard')
  dashboard(@Req() request: AuthenticatedRequest) {
    return this.zoneBasket.dashboard(request.user.id);
  }

  @Get('trades')
  trades(@Req() request: AuthenticatedRequest, @Query('limit') limit?: string) {
    const n = Number(limit);
    return this.zoneBasket.listTrades(request.user.id, Number.isFinite(n) && n > 0 ? Math.min(n, 100) : 50);
  }

  @Get('zones/active')
  activeZone(@Req() request: AuthenticatedRequest, @Query('symbol') symbol = 'XAUUSD') {
    return this.rangeTrading.activeZone(request.user.id, symbol);
  }

  @Get('signals')
  signals(@Req() request: AuthenticatedRequest, @Query('symbol') symbol = 'XAUUSD', @Query('limit') limit = '20') {
    return this.rangeTrading.listSignals(request.user.id, symbol, Number(limit) || 20);
  }

  @Post('scan')
  scan(@Req() request: AuthenticatedRequest, @Body() body: ZoneBasketScanDto) {
    return this.rangeTrading.scanAndPersist(
      request.user.id,
      body.accountId,
      body.symbol?.trim() || 'XAUUSD',
    );
  }
}