import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { IsMongoId, IsOptional, IsString } from 'class-validator';
import { AdminGuard } from '../../auth/admin.guard';
import { AuthGuard, AuthenticatedRequest } from '../../auth/auth.guard';
import { PaginationQueryDto, resolvePage } from '../platform/pagination.dto';
import { TerminalsService } from './terminals.service';

class AdminTerminalsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional({ type: String, description: 'Customer (user) id' })
  @IsOptional()
  @IsMongoId()
  customerId?: string;
}

@ApiTags('Terminals')
@ApiBearerAuth()
@Controller('api/v1')
export class TerminalsController {
  constructor(private readonly terminals: TerminalsService) {}

  /** The caller's own terminals (one per broker account). */
  @Get('terminals')
  @UseGuards(AuthGuard)
  list(@Req() req: AuthenticatedRequest, @Query() query: PaginationQueryDto) {
    const { page, limit, skip } = resolvePage(query);
    return this.terminals.listForCustomer(req.user.id, page, limit, skip);
  }

  @Get('terminals/status')
  @UseGuards(AuthGuard)
  status(@Req() req: AuthenticatedRequest) {
    return this.terminals.statusSummary(req.user.id);
  }

  /** All customers' terminals (admin). */
  @Get('admin/terminals')
  @UseGuards(AdminGuard)
  adminList(@Query() query: AdminTerminalsQueryDto) {
    const { page, limit, skip } = resolvePage(query);
    return this.terminals.listForAdmin(query, page, limit, skip);
  }

  @Get('admin/terminals/status')
  @UseGuards(AdminGuard)
  adminStatus() {
    return this.terminals.statusSummary();
  }
}
