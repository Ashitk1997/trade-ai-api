import { Body, Controller, Get, Patch, Put, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../../auth/auth.guard';
import { SettingsService } from './settings.service';
import { serializeAlertSettings } from './settings.serializer';
import { UpdateFusionAlertSettingsDto } from './dto/update-alert-settings.dto';
import { AccountDailyMinProfitService } from '../../brokers/account-daily-min-profit.service';
import { RequiresFeature } from '../../billing/plan-feature.guard';

@Controller('fusion-agent/settings')
@UseGuards(AuthGuard)
export class FusionAgentSettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly accountDailyMinProfit: AccountDailyMinProfitService,
  ) {}

  @Get()
  async get(@Req() request: AuthenticatedRequest) {
    const doc = await this.settings.getOrCreate(request.user.id);
    return serializeAlertSettings(doc);
  }

  /** @deprecated Use GET /brokers/accounts/daily-min-profit-pnl — kept for older web builds. */
  @Get('mt5-daily-pnl')
  async mt5DailyPnl(@Req() request: AuthenticatedRequest) {
    const accounts = await this.accountDailyMinProfit.snapshotOwner(request.user.id);
    return { accounts };
  }

  @RequiresFeature('fusion_agent', { onlyWhenEnabling: 'mt5AutoTradeEnabled' })
  @Put()
  async savePut(@Req() request: AuthenticatedRequest, @Body() body: UpdateFusionAlertSettingsDto) {
    return this.save(request, body);
  }

  @RequiresFeature('fusion_agent', { onlyWhenEnabling: 'mt5AutoTradeEnabled' })
  @Patch()
  async savePatch(@Req() request: AuthenticatedRequest, @Body() body: UpdateFusionAlertSettingsDto) {
    return this.save(request, body);
  }

  private async save(request: AuthenticatedRequest, body: UpdateFusionAlertSettingsDto) {
    const doc = await this.settings.update(request.user.id, body);
    return serializeAlertSettings(doc);
  }
}