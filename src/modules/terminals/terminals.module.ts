import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../../auth/auth.module';
import { BrokerAccount, BrokerAccountSchema } from '../../brokers/broker-account.schema';
import { BrokersModule } from '../../brokers/brokers.module';
import { TerminalSession, TerminalSessionSchema } from './schemas/terminal-session.schema';
import { TerminalUsageSegment, TerminalUsageSegmentSchema } from './schemas/terminal-usage-segment.schema';
import { TerminalManagerService } from './terminal-manager.service';
import { TerminalRegistryService } from './terminal-registry.service';
import { TerminalsController } from './terminals.controller';
import { TerminalsService } from './terminals.service';

@Module({
  imports: [
    AuthModule,
    BrokersModule,
    MongooseModule.forFeature([
      { name: TerminalSession.name, schema: TerminalSessionSchema },
      { name: TerminalUsageSegment.name, schema: TerminalUsageSegmentSchema },
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
    ]),
  ],
  controllers: [TerminalsController],
  providers: [TerminalRegistryService, TerminalManagerService, TerminalsService],
  exports: [TerminalRegistryService, TerminalManagerService, TerminalsService, MongooseModule],
})
export class TerminalsModule {}
