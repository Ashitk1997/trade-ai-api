import { Body, Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { MrpcScalpAnalyzeDto, MrpcScalpBacktestDto } from './dto/mrpc-scalp-analysis.dto';
import { MrpcScalpAnalysisService } from './mrpc-scalp-analysis.service';

@Controller('mrpc-scalp-analysis')
@UseGuards(AuthGuard)
export class MrpcScalpAnalysisController {
  constructor(private readonly analysis: MrpcScalpAnalysisService) {}

  @Post('analyze')
  analyze(@Req() req: AuthenticatedRequest, @Body() body: MrpcScalpAnalyzeDto) {
    return this.analysis.analyze(req.user.id, body);
  }

  @Get('signals')
  listSignals(
    @Req() req: AuthenticatedRequest,
    @Query('symbol') symbol?: string,
    @Query('limit') limit = '50',
  ) {
    return this.analysis.listSignals(req.user.id, symbol, Number(limit) || 50);
  }

  @Post('backtest')
  backtest(@Req() req: AuthenticatedRequest, @Body() body: MrpcScalpBacktestDto) {
    return this.analysis.runBacktest(req.user.id, body);
  }
}