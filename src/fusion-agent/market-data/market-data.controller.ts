import { Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '../../auth/auth.guard';
import { MarketDataService } from './market-data.service';
import { HistoryQueryDto } from './dto/history-query.dto';
import { defaultSymbols, defaultTimeframes } from '../common/config.helpers';

@Controller('fusion-agent/market')
@UseGuards(AuthGuard)
export class FusionAgentMarketDataController {
  constructor(
    private readonly service: MarketDataService,
    private readonly config: ConfigService,
  ) {}

  @Get('candles')
  getCandles(@Query() query: HistoryQueryDto) {
    return this.service.getHistory(query);
  }

  @Get('latest')
  getLatest(@Query() query: HistoryQueryDto) {
    return this.service.latest(query);
  }

  @Post('sync')
  sync(@Query() query: HistoryQueryDto) {
    return this.service.syncHistory(query);
  }

  @Post('verify-pairs')
  verifyPairs() {
    const symbols = defaultSymbols(this.config);
    const timeframes = defaultTimeframes(this.config);
    return this.service.verifyAllPairs(symbols, timeframes);
  }
}