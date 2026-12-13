import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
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
  constructor(private readonly library: StrategyLibraryService) {}

  @Get('library')
  listLibrary() {
    return this.library.listLibrary();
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
  createAssignment(@Req() request: AuthenticatedRequest, @Body() input: CreateStrategyAssignmentDto) {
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
