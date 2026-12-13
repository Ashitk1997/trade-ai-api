import { UseInterceptors } from '@nestjs/common';
import { TradingAuditInterceptor } from '../modules/audit/trading-audit.interceptor';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Put, Query, Req, UseGuards } from '@nestjs/common';
import { IsBoolean } from 'class-validator';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { PaginationQueryDto, resolvePage } from '../modules/platform/pagination.dto';
import { TelegramOrderIntentService } from './telegram-order-intent.service';
import { TelegramSignalEditApplyService } from './telegram-signal-edit-apply.service';

class EditSettingsDto {
  @ApiProperty({ type: Boolean, description: 'Apply stop-loss/target edits of executed signals to open positions' })
  @IsBoolean()
  applySignalEdits!: boolean;
}
import { TelegramSignalEditService } from './telegram-signal-edit.service';

@ApiTags('Signals')
@ApiBearerAuth()
@UseInterceptors(TradingAuditInterceptor)
@Controller('api/v1/signals')
@UseGuards(AuthGuard)
export class SignalsV1Controller {
  constructor(
    private readonly edits: TelegramSignalEditService,
    private readonly orderIntents: TelegramOrderIntentService,
    private readonly editApply: TelegramSignalEditApplyService,
  ) {}

  /** Edit history of the caller's monitored Telegram signal messages (newest first). */
  @Get('revisions')
  revisions(@Req() req: AuthenticatedRequest, @Query() query: PaginationQueryDto) {
    return this.edits.listForOwner(req.user.id, query.limit ?? 50);
  }

  /** The caller's automated Telegram orders and their recorded outcome (TELEGRAM_ORDER_INTENTS). */
  @Get('order-intents')
  orderIntentList(@Req() req: AuthenticatedRequest, @Query() query: PaginationQueryDto) {
    const { page, limit, skip } = resolvePage(query);
    return this.orderIntents.listForOwner(req.user.id, page, limit, skip);
  }

  /** Whether signal edits are applied to the caller's open positions (needs TELEGRAM_EDIT_APPLY on the server too). */
  @Get('edit-settings')
  async editSettings(@Req() req: AuthenticatedRequest) {
    return {
      applySignalEdits: await this.editApply.customerOptedIn(req.user.id),
      serverEnabled: this.editApply.enabled(),
    };
  }

  @Put('edit-settings')
  updateEditSettings(@Req() req: AuthenticatedRequest, @Body() body: EditSettingsDto) {
    return this.editApply.setCustomerOptIn(req.user.id, body.applySignalEdits);
  }
}
