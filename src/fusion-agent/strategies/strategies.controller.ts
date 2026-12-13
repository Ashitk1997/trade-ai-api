import { Controller, Get, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../../auth/auth.guard';
import { StrategiesService } from './strategies.service';

@Controller('fusion-agent/strategies')
@UseGuards(AuthGuard)
export class FusionAgentStrategiesController {
  constructor(private readonly service: StrategiesService) {}

  @Get()
  list() {
    return this.service.list();
  }
}