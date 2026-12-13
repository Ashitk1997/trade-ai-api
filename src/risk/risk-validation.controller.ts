import { Body, Controller, Param, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { PaperRiskCheckDto } from './dto/paper-risk-check.dto';
import { RiskValidationService } from './risk-validation.service';

@Controller('strategies/assignments')
@UseGuards(AuthGuard)
export class RiskValidationController {
  constructor(private readonly risk: RiskValidationService) {}

  @Post(':assignmentId/risk-check')
  check(
    @Req() request: AuthenticatedRequest,
    @Param('assignmentId') assignmentId: string,
    @Body() input: PaperRiskCheckDto,
  ) {
    return this.risk.checkAssignment(request.user.id, assignmentId, input);
  }
}
