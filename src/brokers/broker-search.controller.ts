import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { BrokerServerSearchService } from './broker-server-search.service';

@Controller('brokers')
@UseGuards(AuthGuard)
export class BrokerSearchController {
  constructor(private readonly search: BrokerServerSearchService) {}

  @Get('server-search')
  searchServers(@Query('company') company = '') {
    return this.search.search(company);
  }
}
