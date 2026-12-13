import { UseInterceptors } from '@nestjs/common';
import { TradingAuditInterceptor } from '../modules/audit/trading-audit.interceptor';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import {
  TelegramAutoTradeDto,
  TelegramSmartOrderSettingsDto,
  TelegramConnectPhoneDto,
  TelegramHistoryImportDto,
  TelegramSignalsExportDto,
  TelegramNotifyLiveDto,
  TelegramMessageForwardDto,
  TelegramTrailSlToggleDto,
  TelegramSetGroupEnabledDto,
  TelegramUpsertGroupsDto,
  TelegramVerifyCodeDto,
  TelegramVerifyPasswordDto,
} from './dto/telegram-group-signals.dto';
import { TelegramGroupSignalsService } from './telegram-group-signals.service';
import { TelegramParserTemplateService } from './telegram-parser-template.service';
import {
  CreateParserTemplateDto,
  ParserTemplatePreviewDto,
  UpdateParserTemplateDto,
} from './dto/telegram-parser-template.dto';
import { RequiresFeature } from '../billing/plan-feature.guard';

@UseInterceptors(TradingAuditInterceptor)
@Controller('telegram-group-signals')
@UseGuards(AuthGuard)
export class TelegramGroupSignalsController {
  constructor(
    private readonly signals: TelegramGroupSignalsService,
    private readonly parserTemplates: TelegramParserTemplateService,
  ) {}

  @Get('parser-templates')
  listParserTemplates(@Req() req: AuthenticatedRequest) {
    return this.parserTemplates.list(req.user.id);
  }

  /** Learn from a sample + selected lines and show what would be read; saves nothing. */
  @HttpCode(200)
  @Post('parser-templates/preview')
  previewParserTemplate(@Body() body: ParserTemplatePreviewDto) {
    return this.parserTemplates.preview(body);
  }

  @RequiresFeature('telegram_signals')
  @Post('parser-templates')
  createParserTemplate(@Req() req: AuthenticatedRequest, @Body() body: CreateParserTemplateDto) {
    return this.parserTemplates.create(req.user.id, body);
  }

  @RequiresFeature('telegram_signals')
  @Patch('parser-templates/:id')
  updateParserTemplate(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: UpdateParserTemplateDto,
  ) {
    return this.parserTemplates.update(req.user.id, id, body);
  }

  @Delete('parser-templates/:id')
  deleteParserTemplate(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.parserTemplates.remove(req.user.id, id);
  }

  @Get('status')
  status(@Req() req: AuthenticatedRequest) {
    return this.signals.connectionStatus(req.user.id);
  }

  @RequiresFeature('telegram_signals')
  @Post('connect/phone')
  connectPhone(@Req() req: AuthenticatedRequest, @Body() body: TelegramConnectPhoneDto) {
    return this.signals.startConnect(req.user.id, body.phoneNumber);
  }

  @Post('connect/code')
  verifyCode(@Req() req: AuthenticatedRequest, @Body() body: TelegramVerifyCodeDto) {
    return this.signals.verifyCodeAndListen(req.user.id, body.code);
  }

  @Post('connect/password')
  verifyPassword(@Req() req: AuthenticatedRequest, @Body() body: TelegramVerifyPasswordDto) {
    return this.signals.verifyPassword(req.user.id, body.password);
  }

  @Post('disconnect')
  disconnect(@Req() req: AuthenticatedRequest) {
    return this.signals.disconnect(req.user.id);
  }

  @Get('groups/discover')
  discoverGroups(@Req() req: AuthenticatedRequest) {
    return this.signals.syncDiscoveredGroups(req.user.id);
  }

  @Get('groups')
  listGroups(@Req() req: AuthenticatedRequest) {
    return this.signals.listMonitoredGroups(req.user.id);
  }

  @Get('groups/forward-destinations')
  listForwardDestinations(@Req() req: AuthenticatedRequest) {
    return this.signals.listForwardDestinationGroups(req.user.id);
  }

  @RequiresFeature('telegram_signals')
  @Post('groups')
  upsertGroups(@Req() req: AuthenticatedRequest, @Body() body: TelegramUpsertGroupsDto) {
    return this.signals.upsertMonitoredGroups(req.user.id, body.groups);
  }

  @Patch('groups/:chatId')
  setGroupEnabled(
    @Req() req: AuthenticatedRequest,
    @Param('chatId') chatId: string,
    @Body() body: TelegramSetGroupEnabledDto,
  ) {
    return this.signals.setGroupEnabled(req.user.id, decodeURIComponent(chatId), body.enabled);
  }

  @Patch('settings/notify-live')
  setNotifyLive(@Req() req: AuthenticatedRequest, @Body() body: TelegramNotifyLiveDto) {
    return this.signals.setNotifyLive(req.user.id, body.enabled);
  }

  @Patch('settings/message-forward')
  setMessageForward(@Req() req: AuthenticatedRequest, @Body() body: TelegramMessageForwardDto) {
    return this.signals.setMessageForward(req.user.id, body);
  }

  @Patch('settings/trail-sl')
  setTrailSl(@Req() req: AuthenticatedRequest, @Body() body: TelegramTrailSlToggleDto) {
    return this.signals.setTrailSlToggle(req.user.id, body.enabled);
  }

  @RequiresFeature('telegram_auto_trade', { onlyWhenEnabling: true })
  @Patch('settings/auto-trade')
  setAutoTrade(@Req() req: AuthenticatedRequest, @Body() body: TelegramAutoTradeDto) {
    return this.signals.setAutoTrade(req.user.id, {
      enabled: body.enabled,
      accountId: body.accountId,
      volume: body.volume,
      accountVolumes: body.accountVolumes,
      entryTolerancePoints: body.entryTolerancePoints,
      trailSlEnabled: body.trailSlEnabled,
      trailStartPoints: body.trailStartPoints,
      trailSlUpsidePoints: body.trailSlUpsidePoints,
      trailSlDownsidePoints: body.trailSlDownsidePoints,
      omitTakeProfit: body.omitTakeProfit,
      smartOrderEnabled: body.smartOrderEnabled,
    });
  }

  @Patch('settings/smart-order')
  setSmartOrder(@Req() req: AuthenticatedRequest, @Body() body: TelegramSmartOrderSettingsDto) {
    return this.signals.setSmartOrder(req.user.id, body);
  }

  @RequiresFeature('telegram_signals')
  @Post('groups/:chatId/import-history')
  importHistory(
    @Req() req: AuthenticatedRequest,
    @Param('chatId') chatId: string,
    @Body() body: TelegramHistoryImportDto,
  ) {
    return this.signals.importHistory(req.user.id, decodeURIComponent(chatId), body.limit);
  }

  @Get('signals')
  listSignals(
    @Req() req: AuthenticatedRequest,
    @Query('limit') limit = '50',
    @Query('today') today?: string,
    @Query('listening') listening?: string,
  ) {
    const todayOnly = today === '1' || today === 'true';
    const listeningOnly = listening === '1' || listening === 'true';
    return this.signals.listSignals(req.user.id, Number(limit) || 50, todayOnly, listeningOnly);
  }

  @Post('signals/export')
  @HttpCode(200)
  async exportSignals(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() body: TelegramSignalsExportDto,
  ): Promise<StreamableFile> {
    const { buffer, rowCount } = await this.signals.exportSignalsXlsx(req.user.id, body);
    res.setHeader('X-Tg-Export-Rows', String(rowCount));
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="tg-signals-export.xlsx"',
    });
  }

  @Get('signals/received')
  receivedQueue(@Req() req: AuthenticatedRequest, @Query('limit') limit = '20') {
    return this.signals.listReceivedSignals(req.user.id, Number(limit) || 20);
  }
}