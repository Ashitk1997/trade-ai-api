import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { StrategyAccessService } from '../access/strategy-access.service';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import {
  CreateStrategyAssignmentDto,
  PublishStrategyVersionDto,
  UpdateStrategyAssignmentDto,
} from './dto/strategy-assignment.dto';
import { StrategyLibraryService } from './strategy-library.service';
import { RequiresFeature } from '../billing/plan-feature.guard';

@Controller('strategies')
@UseGuards(AuthGuard)
export class StrategyLibraryController {
  constructor(private readonly library: StrategyLibraryService, private readonly rules: StrategyAccessService) {}

  @Get('library')
  async listLibrary(@Req() request: AuthenticatedRequest) {
    const { allows } = await this.rules.of(request.user.id);
    return (await this.library.listLibrary()).filter(({ strategyKey }) => allows('FOREX', strategyKey));
  }

  @Post('library/versions')
  publishVersion(@Body() input: PublishStrategyVersionDto) {
    return this.library.publishVersion(input);
  }

  @Get('assignments')
  listAssignments(@Req() request: AuthenticatedRequest, @Query('accountId') accountId?: string) {
    return this.library.listAssignments(request.user.id, accountId);
  }

  @RequiresFeature('auto_trade')
  @Post('assignments')
  async createAssignment(@Req() request: AuthenticatedRequest, @Body() input: CreateStrategyAssignmentDto) {
    await this.rules.assertStrategy(request.user.id, 'FOREX', input.strategyKey);
    return this.library.createAssignment(request.user.id, input);
  }

  @RequiresFeature('auto_trade', { onlyWhenEnabling: true })
  @Patch('assignments/:assignmentId')
  updateAssignment(
    @Req() request: AuthenticatedRequest,
    @Param('assignmentId') assignmentId: string,
    @Body() input: UpdateStrategyAssignmentDto,
  ) {
    return this.library.updateAssignment(request.user.id, assignmentId, input);
  }
}
