import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Patch, Put, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { SuperAdminGuard } from '../auth/super-admin.guard';
import { OwnerSymbolListDto, UserSymbolToggleDto } from './symbols.dto';
import { SymbolAccessService } from './symbol-access.service';

/** The signed-in user's symbol list: owner master list with the user's own switches applied. */
@ApiTags('symbols')
@ApiBearerAuth()
@Controller('api/v1/symbols')
@UseGuards(AuthGuard)
export class SymbolsController {
  constructor(private readonly symbols: SymbolAccessService) {}

  @Get()
  mine(@Req() req: AuthenticatedRequest) {
    return this.symbols.forUser(req.user.id);
  }

  @Patch('me')
  toggle(@Req() req: AuthenticatedRequest, @Body() body: UserSymbolToggleDto) {
    return this.symbols.setUserSymbol(req.user.id, body.symbol, body.enabled);
  }
}

/** Owner master symbol list. Super admin only. */
@ApiTags('owner')
@ApiBearerAuth()
@Controller('api/v1/admin/owner/symbols')
@UseGuards(SuperAdminGuard)
export class OwnerSymbolsController {
  constructor(private readonly symbols: SymbolAccessService) {}

  @Get()
  async list() {
    return { symbols: await this.symbols.ownerList() };
  }

  @Put()
  update(@Req() req: AuthenticatedRequest, @Body() body: OwnerSymbolListDto) {
    return this.symbols.updateOwnerList(req.user.id, body.symbols);
  }
}
