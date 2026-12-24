import { Body, Controller, ForbiddenException, Get, Post, Put, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, type AuthenticatedRequest } from '../../auth/auth.guard';
import { isPlatformStaff } from '../../users/user-role';
import { UpdateFusionSettingDto } from './fusion.dto';
import { FusionService } from './fusion.service';

/** India Fusion AI agent (alerts only). Platform staff only while it is tested. */
@Controller('india/fusion')
@UseGuards(AuthGuard)
export class FusionController {
  constructor(private readonly fusion: FusionService) {}

  private staff(req: AuthenticatedRequest): string {
    if (!isPlatformStaff(req.user.role)) throw new ForbiddenException('India Fusion AI is not open yet.');
    return req.user.id;
  }

  @Get()
  overview(@Req() req: AuthenticatedRequest) {
    return this.fusion.overview(this.staff(req));
  }

  @Put('settings')
  settings(@Req() req: AuthenticatedRequest, @Body() body: UpdateFusionSettingDto) {
    return this.fusion.saveSetting(this.staff(req), body);
  }

  /** Scores all indices now; shown on the dashboard, never sent. */
  @Post('refresh')
  @Throttle({ default: { limit: 4, ttl: 60_000 } })
  async refresh(@Req() req: AuthenticatedRequest) {
    const ownerId = this.staff(req);
    try {
      return await this.fusion.refresh(ownerId);
    } catch (error) {
      throw new ServiceUnavailableException(error instanceof Error ? error.message : 'Could not score the indices.');
    }
  }
}
