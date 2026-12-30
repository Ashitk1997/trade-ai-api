import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch, Put, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { SuperAdminGuard } from '../auth/super-admin.guard';
import { CustomerAccessDto, OwnerStrategiesDto } from './access.dto';
import { StrategyAccessService } from './strategy-access.service';
import { listedStrategies } from './strategy-list';

/** What the owner opened for the signed-in user: the apps hide the rest. */
@Controller('api/v1/access')
@UseGuards(AuthGuard)
export class AccessController {
  constructor(private readonly access: StrategyAccessService) {}

  @Get()
  async mine(@Req() req: AuthenticatedRequest) {
    const { owner, telegram, allows } = await this.access.of(req.user.id);
    return {
      owner, telegramSettings: telegram,
      hiddenStrategies: listedStrategies().filter(({ market, id }) => !allows(market, id)).map(({ key }) => key),
    };
  }
}

/** The owner's switches: the list for everybody, and the exceptions of one customer. */
@Controller('api/v1/admin/owner')
@UseGuards(SuperAdminGuard)
export class OwnerAccessController {
  constructor(private readonly access: StrategyAccessService) {}

  @Get('strategies')
  async strategies() {
    const disabled = await this.access.disabled();
    return { strategies: listedStrategies().map((row) => ({ ...row, enabled: !disabled.includes(row.key) })) };
  }

  @Put('strategies')
  async setStrategies(@Req() req: AuthenticatedRequest, @Body() body: OwnerStrategiesDto) {
    await this.access.setDisabled(req.user.id, this.known(body.disabled));
    return this.strategies();
  }

  @Get('customers/:customerId/access')
  async customer(@Param('customerId') customerId: string) {
    const found = await this.access.customer(customerId);
    if (!found) throw new NotFoundException('Customer not found.');
    return { ...found, ...(await this.strategies()) };
  }

  @Patch('customers/:customerId/access')
  async setCustomer(@Req() req: AuthenticatedRequest, @Param('customerId') customerId: string, @Body() body: CustomerAccessDto) {
    const found = await this.access.customer(customerId);
    if (!found) throw new NotFoundException('Customer not found.');
    if (found.owner) throw new BadRequestException('The platform owner always has everything.');
    if (body.overrides) this.known(body.overrides.map(({ key }) => key));
    await this.access.setCustomer(req.user.id, customerId, {
      telegramSettings: body.telegramSettings, overrides: body.overrides?.map(({ key, enabled }) => ({ key, enabled })),
    });
    return this.customer(customerId);
  }

  private known(keys: string[]): string[] {
    const all = new Set(listedStrategies().map(({ key }) => key));
    const wrong = keys.find((key) => !all.has(key));
    if (wrong !== undefined) throw new BadRequestException(`Unknown strategy: ${wrong}`);
    if (new Set(keys).size !== keys.length) throw new BadRequestException('A strategy is listed twice.');
    return keys;
  }
}
