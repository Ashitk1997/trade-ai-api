import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../../auth/auth.guard';
import { BacktestReportDto } from '../../strategies/dto/strategy.dto';
import { PaginationQueryDto, resolvePage } from '../platform/pagination.dto';
import { BacktestJobsService } from './backtest-jobs.service';
import { RequiresFeature } from '../../billing/plan-feature.guard';

@ApiTags('Backtests')
@ApiBearerAuth()
@Controller('api/v1/backtests')
@UseGuards(AuthGuard)
export class BacktestJobsController {
  constructor(private readonly jobs: BacktestJobsService) {}

  /** Queue a backtest. Body is the same as POST /strategies/backtest-report. Returns 202-style job info. */
  @RequiresFeature('backtest')
  @Post()
  submit(@Req() req: AuthenticatedRequest, @Body() body: BacktestReportDto) {
    return this.jobs.submit(req.user.id, body);
  }

  @Get()
  list(@Req() req: AuthenticatedRequest, @Query() query: PaginationQueryDto) {
    const { page, limit, skip } = resolvePage(query);
    return this.jobs.list(req.user.id, page, limit, skip);
  }

  /** Job status, and the full report once it has succeeded. */
  @Get(':id')
  get(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.jobs.get(req.user.id, id);
  }

  @Post(':id/cancel')
  cancel(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.jobs.cancel(req.user.id, id);
  }
}
