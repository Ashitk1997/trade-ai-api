import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.guard';
import { SuperAdminGuard } from '../auth/super-admin.guard';
import { resolvePage } from '../modules/platform/pagination.dto';
import {
  OwnerCreatePlanDto,
  OwnerCustomersQueryDto,
  OwnerGrantAddonDto,
  OwnerOrderIntentsQueryDto,
  OwnerPlanFieldsDto,
  OwnerUpdateSubscriptionDto,
} from './owner-admin.dto';
import { OwnerAdminService } from './owner-admin.service';
import { InvoiceService } from '../billing/invoice.service';
import { InvoiceSettingsDto, OwnerInvoicesQueryDto } from '../billing/dto/invoice.dto';

/** Product-owner console API. Super admin only. */
@ApiTags('owner')
@ApiBearerAuth()
@Controller('api/v1/admin/owner')
@UseGuards(SuperAdminGuard)
export class OwnerAdminController {
  constructor(
    private readonly owner: OwnerAdminService,
    private readonly invoices: InvoiceService,
  ) {}

  @Get('invoices')
  listInvoices(@Query() query: OwnerInvoicesQueryDto) {
    const { page, limit, skip } = resolvePage(query, 50);
    return this.invoices.listForOwner(query, page, limit, skip);
  }

  @Get('invoice-settings')
  invoiceSettings() {
    return this.invoices.getOwnerSettings();
  }

  /** Seller details printed on NEW invoices; issued invoices keep their copy. */
  @Put('invoice-settings')
  updateInvoiceSettings(@Body() body: InvoiceSettingsDto) {
    return this.invoices.updateSettings(body);
  }

  @Get('overview')
  overview() {
    return this.owner.overview();
  }

  @Get('customers')
  customers(@Query() query: OwnerCustomersQueryDto) {
    const { page, limit, skip } = resolvePage(query, 25);
    return this.owner.listCustomers(query, page, limit, skip);
  }

  @Get('customers/:customerId')
  customer(@Param('customerId') customerId: string) {
    return this.owner.customerDetail(customerId);
  }

  @Patch('customers/:customerId/subscription')
  updateSubscription(
    @Req() req: AuthenticatedRequest,
    @Param('customerId') customerId: string,
    @Body() body: OwnerUpdateSubscriptionDto,
  ) {
    return this.owner.updateSubscription(req.user.id, customerId, body);
  }

  @Post('customers/:customerId/addons')
  grantAddon(@Req() req: AuthenticatedRequest, @Param('customerId') customerId: string, @Body() body: OwnerGrantAddonDto) {
    return this.owner.grantAddon(req.user.id, customerId, body);
  }

  @Delete('customers/:customerId/addons/:planId')
  revokeAddon(@Req() req: AuthenticatedRequest, @Param('customerId') customerId: string, @Param('planId') planId: string) {
    return this.owner.revokeAddon(req.user.id, customerId, planId);
  }

  @Get('plans')
  plans() {
    return this.owner.listPlans();
  }

  @Post('plans')
  createPlan(@Req() req: AuthenticatedRequest, @Body() body: OwnerCreatePlanDto) {
    return this.owner.createPlan(req.user.id, body);
  }

  @Patch('plans/:planId')
  updatePlan(@Req() req: AuthenticatedRequest, @Param('planId') planId: string, @Body() body: OwnerPlanFieldsDto) {
    return this.owner.updatePlan(req.user.id, planId, body);
  }

  @Get('order-intents')
  orderIntents(@Query() query: OwnerOrderIntentsQueryDto) {
    const { page, limit, skip } = resolvePage(query, 50);
    return this.owner.orderIntents(query.state, page, limit, skip);
  }
}
