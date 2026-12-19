import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import { SuperAdminGuard } from '../../auth/super-admin.guard';
import { BrokerSettingsDto } from '../engine/dto';
import { BrokerRegistry } from './broker.registry';

/** Owner console: which brokers customers can pick, and each broker's API keys. Super admin only. */
@Controller('india/admin/brokers')
@UseGuards(SuperAdminGuard)
export class BrokerAdminController {
  constructor(private readonly brokers: BrokerRegistry) {}

  @Get()
  list() {
    return { brokers: this.brokers.ownerList() };
  }

  @Put(':id')
  async save(@Param('id') id: string, @Body() body: BrokerSettingsDto) {
    return { brokers: await this.brokers.saveSettings(id, body) };
  }
}
