import { Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../../auth/auth.guard';
import { FusionService } from './fusion.service';

@Controller('fusion-agent/sentiment')
@UseGuards(AuthGuard)
export class FusionAgentSentimentController {
  constructor(private readonly fusion: FusionService) {}

  @Get('pulse')
  pulse(@Req() request: AuthenticatedRequest) {
    return this.fusion.evaluateMarket(request.user.id);
  }

  @Post('evaluate')
  evaluate(
    @Req() request: AuthenticatedRequest,
    @Query('symbol') symbol: string,
    @Query('timeframe') timeframe = '5m',
  ) {
    return this.fusion.evaluateSymbol(request.user.id, symbol.toUpperCase(), timeframe);
  }
}