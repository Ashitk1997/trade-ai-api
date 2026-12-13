import { Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { PositionService } from './position.service';

@SkipThrottle()
@Controller('positions')
@UseGuards(AuthGuard)
export class PositionController {
  constructor(private readonly positions: PositionService) {}

  @Get('dashboard')
  dashboard(@Req() request: AuthenticatedRequest) {
    return this.positions.getDashboard(request.user.id);
  }

  @Get('snapshot')
  ownerSnapshot(
    @Req() request: AuthenticatedRequest,
    @Query('accountId') accountId?: string,
  ) {
    return this.positions.getOwnerSnapshot(request.user.id, accountId?.trim() || undefined);
  }

  @Get('accounts/:accountId/snapshot')
  snapshot(@Req() request: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.positions.getSnapshot(request.user.id, accountId);
  }

  @Post('accounts/:accountId/sync')
  sync(@Req() request: AuthenticatedRequest, @Param('accountId') accountId: string) {
    return this.positions.manualSync(request.user.id, accountId);
  }
}