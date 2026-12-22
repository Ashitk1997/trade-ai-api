import { BadRequestException, Body, Controller, Get, Param, Patch, Query, Req, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../auth/admin.guard';
import { SuperAdminGuard } from '../auth/super-admin.guard';
import { AuthenticatedRequest } from '../auth/auth.guard';
import { AdminService } from './admin.service';
import { AdminListUsersQuery } from './dto/admin-list-users.query';
import { AdminSetPlanDto } from './dto/admin-set-plan.dto';
import { AdminSetRoleDto } from './dto/admin-set-role.dto';
import { AdminSetSuspendedDto } from './dto/admin-set-suspended.dto';
import { ReviewPaymentRequestDto } from '../billing/dto/review-payment-request.dto';
import { ManualPaymentService } from '../billing/manual-payment.service';
import { BillingPlanService } from '../billing/billing-plan.service';
import { AdminUpdateBillingPlanDto } from './dto/admin-update-billing-plan.dto';
import type { SubscriptionPlanId } from '../billing/subscription.schema';

@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly manualPayment: ManualPaymentService,
    private readonly billingPlans: BillingPlanService,
  ) {}

  @Get('overview')
  @UseGuards(AdminGuard)
  overview() {
    return this.admin.overview();
  }

  @Get('users')
  @UseGuards(SuperAdminGuard)
  listUsers(@Query() query: AdminListUsersQuery) {
    return this.admin.listUsers(query.skip ?? 0, query.limit ?? 40, query.q);
  }

  @Patch('users/:userId/role')
  @UseGuards(SuperAdminGuard)
  setRole(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() body: AdminSetRoleDto,
  ) {
    return this.admin.setUserRole(request.user.id, userId, body.role);
  }

  @Patch('users/:userId/subscription')
  @UseGuards(SuperAdminGuard)
  setPlan(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() body: AdminSetPlanDto,
  ) {
    return this.admin.setUserPlan(request.user.id, userId, body.planId);
  }

  @Patch('users/:userId/suspended')
  @UseGuards(SuperAdminGuard)
  setSuspended(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() body: AdminSetSuspendedDto,
  ) {
    return this.admin.setUserSuspended(request.user.id, userId, body.suspended, { reason: body.reason, showMessage: body.showMessage });
  }

  @Get('audit')
  @UseGuards(SuperAdminGuard)
  audit(@Query('limit') limit?: string) {
    return this.admin.listAudit(Number(limit) || 50);
  }

  @Get('billing/plans')
  @UseGuards(SuperAdminGuard)
  listBillingPlans() {
    return this.billingPlans.listPlans();
  }

  @Patch('billing/plans/:planId')
  @UseGuards(SuperAdminGuard)
  updateBillingPlan(@Param('planId') planId: string, @Body() body: AdminUpdateBillingPlanDto) {
    const allowed: SubscriptionPlanId[] = ['starter', 'pro', 'nexus'];
    if (!allowed.includes(planId as SubscriptionPlanId)) {
      throw new BadRequestException('Invalid planId.');
    }
    return this.billingPlans.updatePlan(planId as SubscriptionPlanId, body);
  }

  @Get('payment-requests')
  @UseGuards(SuperAdminGuard)
  paymentRequests(
    @Query('status') status?: 'pending' | 'approved' | 'rejected' | 'all',
    @Query('limit') limit?: string,
  ) {
    return this.manualPayment.listForAdmin(status ?? 'pending', Number(limit) || 40);
  }

  @Patch('payment-requests/:requestId/approve')
  @UseGuards(SuperAdminGuard)
  approvePayment(
    @Req() request: AuthenticatedRequest,
    @Param('requestId') requestId: string,
    @Body() body: ReviewPaymentRequestDto,
  ) {
    return this.manualPayment.approve(request.user.id, requestId, body.note);
  }

  @Patch('payment-requests/:requestId/reject')
  @UseGuards(SuperAdminGuard)
  rejectPayment(
    @Req() request: AuthenticatedRequest,
    @Param('requestId') requestId: string,
    @Body() body: ReviewPaymentRequestDto,
  ) {
    return this.manualPayment.reject(request.user.id, requestId, body.note);
  }
}