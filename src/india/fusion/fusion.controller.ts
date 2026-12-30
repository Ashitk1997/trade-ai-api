import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Put, Query, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { StrategyAccessService } from '../../access/strategy-access.service';
import { AuthGuard, type AuthenticatedRequest } from '../../auth/auth.guard';
import { isPlatformStaff } from '../../users/user-role';
import { IndiaAccessService } from '../common/india-access.service';
import { FusionBacktestService } from './fusion-backtest.service';
import { CreateFusionBacktestDto, FusionExportDto, UpdateFusionSettingDto } from './fusion.dto';
import { FusionService } from './fusion.service';

/** India Fusion AI agent (alerts and paper trades). Staff, and customers whose plan or add-on includes it. */
@Controller('india/fusion')
@UseGuards(AuthGuard)
export class FusionController {
  constructor(
    private readonly fusion: FusionService,
    private readonly backtests: FusionBacktestService,
    private readonly access: IndiaAccessService,
    private readonly rules: StrategyAccessService,
  ) {}

  private isStaff(req: AuthenticatedRequest): boolean {
    return isPlatformStaff(req.user.role);
  }

  /** The user's id, once they may use it. */
  private async staff(req: AuthenticatedRequest): Promise<string> {
    await this.rules.assertStrategy(req.user.id, 'INDIA', 'FUSION_AI');
    if (await this.access.fusionAllowed(req.user.id, this.isStaff(req))) return req.user.id;
    throw new ForbiddenException({
      statusCode: 403,
      code: 'PLAN_FEATURE_REQUIRED',
      feature: 'india_fusion',
      message: 'Your plan does not include India Fusion AI. Buy the India plan or add-on under Billing.',
    });
  }

  @Get()
  async overview(@Req() req: AuthenticatedRequest) {
    return this.fusion.overview(await this.staff(req), undefined, this.isStaff(req));
  }

  @Put('settings')
  async settings(@Req() req: AuthenticatedRequest, @Body() body: UpdateFusionSettingDto) {
    return this.fusion.saveSetting(await this.staff(req), body, this.isStaff(req));
  }

  /** Scores all indices now; shown on the dashboard, never sent. */
  @Post('refresh')
  @Throttle({ default: { limit: 4, ttl: 60_000 } })
  async refresh(@Req() req: AuthenticatedRequest) {
    const ownerId = await this.staff(req);
    try {
      return await this.fusion.refresh(ownerId);
    } catch (error) {
      throw new ServiceUnavailableException(error instanceof Error ? error.message : 'Could not score the indices.');
    }
  }

  /** Backtests of the agent on past candles (technical part only), queued for the backtest process. */
  @Get('backtests')
  async backtestList(@Req() req: AuthenticatedRequest) {
    return this.backtests.list(await this.staff(req));
  }

  @Post('backtests')
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  async backtestCreate(@Req() req: AuthenticatedRequest, @Body() body: CreateFusionBacktestDto) {
    return this.backtests.create(await this.staff(req), body);
  }

  @Get('backtests/:id')
  async backtestGet(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.backtests.get(await this.staff(req), id);
  }

  /** The result as a PDF, PNG or CSV (base64 in JSON). */
  @Get('backtests/:id/export')
  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  async backtestExport(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Query() query: FusionExportDto) {
    return this.backtests.export(await this.staff(req), id, query.format);
  }

  @Delete('backtests/:id')
  async backtestRemove(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.backtests.remove(await this.staff(req), id);
  }
}
