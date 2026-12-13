import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsDate, IsIn, IsMongoId, IsOptional, IsString, MaxLength } from 'class-validator';
import { AdminGuard } from '../../auth/admin.guard';
import { AuthGuard, AuthenticatedRequest } from '../../auth/auth.guard';
import { PaginationQueryDto, resolvePage } from '../platform/pagination.dto';
import { TradingAuditService } from './trading-audit.service';

class TradingAuditQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsMongoId()
  accountId?: string;

  @ApiPropertyOptional({ enum: ['success', 'error'] })
  @IsOptional()
  @IsIn(['success', 'error'])
  outcome?: 'success' | 'error';

  @ApiPropertyOptional({ type: String, description: 'Substring of the action, e.g. "close-position"' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  action?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;
}

class AdminTradingAuditQueryDto extends TradingAuditQueryDto {
  @ApiPropertyOptional({ type: String, description: 'Customer (user) id' })
  @IsOptional()
  @IsMongoId()
  customerId?: string;
}

@ApiTags('Audit')
@ApiBearerAuth()
@Controller('api/v1')
export class TradingAuditController {
  constructor(private readonly audit: TradingAuditService) {}

  /** The caller's own trading and automation-setting actions (newest first). */
  @Get('audit/trading')
  @UseGuards(AuthGuard)
  mine(@Req() req: AuthenticatedRequest, @Query() query: TradingAuditQueryDto) {
    const { page, limit, skip } = resolvePage(query);
    return this.audit.list({ ...query, actorId: req.user.id }, page, limit, skip);
  }

  @Get('admin/audit/trading')
  @UseGuards(AdminGuard)
  all(@Query() query: AdminTradingAuditQueryDto) {
    const { page, limit, skip } = resolvePage(query);
    return this.audit.list({ ...query, actorId: query.customerId }, page, limit, skip);
  }
}
