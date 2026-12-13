import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../../auth/admin.guard';
import { AuthenticatedRequest } from '../../auth/auth.guard';
import { SuperAdminGuard } from '../../auth/super-admin.guard';
import { PaginationQueryDto, resolvePage } from '../platform/pagination.dto';
import {
  CreateReconciliationDto,
  LedgerQueryDto,
  RecordAdjustmentDto,
  RecordProviderBalanceDto,
  RecordRechargeDto,
  UpdateCompanyWalletDto,
  UsageQueryDto,
} from './company-billing.dto';
import { CompanyBillingService } from './company-billing.service';

/**
 * Company MRPC cost tracking. Read: admin. Write (money records, settings): super admin only.
 * Customer subscription billing stays under /billing and is not mixed in here.
 */
@ApiTags('Company billing (MRPC)')
@ApiBearerAuth()
@Controller('api/v1/billing')
export class CompanyBillingController {
  constructor(private readonly billing: CompanyBillingService) {}

  @Get('company-wallet')
  @UseGuards(AdminGuard)
  wallet() {
    return this.billing.getWallet();
  }

  @Patch('company-wallet')
  @UseGuards(SuperAdminGuard)
  updateWallet(@Req() req: AuthenticatedRequest, @Body() body: UpdateCompanyWalletDto) {
    return this.billing.updateWallet(req.user.id, body);
  }

  @Post('company-wallet/provider-balance')
  @UseGuards(SuperAdminGuard)
  providerBalance(@Req() req: AuthenticatedRequest, @Body() body: RecordProviderBalanceDto) {
    return this.billing.recordProviderBalance(req.user.id, body);
  }

  @Get('company-wallet/recharges')
  @UseGuards(AdminGuard)
  recharges(@Query() query: PaginationQueryDto) {
    const { page, limit, skip } = resolvePage(query);
    return this.billing.listRecharges(page, limit, skip);
  }

  /** Records a recharge already paid at the MRPC provider. Does not move money. */
  @Post('company-wallet/recharges')
  @UseGuards(SuperAdminGuard)
  recordRecharge(@Req() req: AuthenticatedRequest, @Body() body: RecordRechargeDto) {
    return this.billing.recordRecharge(req.user.id, body);
  }

  @Post('ledger/adjustments')
  @UseGuards(SuperAdminGuard)
  adjustment(@Req() req: AuthenticatedRequest, @Body() body: RecordAdjustmentDto) {
    return this.billing.recordAdjustment(req.user.id, body);
  }

  @Get('ledger')
  @UseGuards(AdminGuard)
  ledger(@Query() query: LedgerQueryDto) {
    const { page, limit, skip } = resolvePage(query);
    return this.billing.listLedger(query.type, page, limit, skip);
  }

  @Get('mrpc-usage')
  @UseGuards(AdminGuard)
  usage(@Query() query: UsageQueryDto) {
    return this.billing.usage(query.month, query.groupBy);
  }

  @Get('mrpc-usage/reconciliations')
  @UseGuards(AdminGuard)
  reconciliations(@Query() query: PaginationQueryDto) {
    const { page, limit, skip } = resolvePage(query);
    return this.billing.listReconciliations(page, limit, skip);
  }

  @Post('mrpc-usage/reconciliations')
  @UseGuards(SuperAdminGuard)
  reconcile(@Req() req: AuthenticatedRequest, @Body() body: CreateReconciliationDto) {
    return this.billing.createReconciliation(req.user.id, body);
  }
}
