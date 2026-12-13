import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { QueuePaperExecutionDto } from './dto/queue-paper-execution.dto';
import { ExecutionService } from './execution.service';

@Controller()
@UseGuards(AuthGuard)
export class ExecutionController {
  constructor(private readonly executions: ExecutionService) {}

  @Post('strategies/assignments/:assignmentId/executions')
  submit(
    @Req() request: AuthenticatedRequest,
    @Param('assignmentId') assignmentId: string,
    @Body() input: QueuePaperExecutionDto,
  ) {
    return this.executions.submit(request.user.id, assignmentId, input);
  }

  @Post('executions/:jobId/reconcile')
  reconcile(@Req() request: AuthenticatedRequest, @Param('jobId') jobId: string) {
    return this.executions.reconcile(request.user.id, jobId);
  }

  @Get('executions')
  list(@Req() request: AuthenticatedRequest, @Query('accountId') accountId?: string) {
    return this.executions.list(request.user.id, accountId);
  }
}
