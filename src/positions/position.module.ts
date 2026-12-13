import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { BrokersModule } from '../brokers/brokers.module';
import { BrokerAccount, BrokerAccountSchema } from '../brokers/broker-account.schema';
import { MrpcWebSocketService } from './mrpc-websocket.service';
import { registerPositionMonitor, unregisterPositionMonitor } from '../brokers/position-monitor.port';
import { PositionAccountCoordinator } from './position-account.coordinator';
import { PositionController } from './position.controller';
import { PositionEventProcessor } from './position-event.processor';
import { PositionGateway } from './position.gateway';
import { PositionOwnerSnapshotService } from './position-owner-snapshot.service';
import { PositionRepository } from './position.repository';
import { PositionService } from './position.service';
import { PositionSyncService } from './position-sync.service';
import { AccountSyncLog, AccountSyncLogSchema } from './schemas/account-sync-log.schema';
import { StoredPendingOrder, StoredPendingOrderSchema } from './schemas/pending-order.schema';
import { StoredPositionEvent, StoredPositionEventSchema } from './schemas/position-event.schema';
import { StoredPosition, StoredPositionSchema } from './schemas/position.schema';

@Module({
  imports: [
    AuthModule,
    BrokersModule,
    MongooseModule.forFeature([
      { name: BrokerAccount.name, schema: BrokerAccountSchema },
      { name: StoredPosition.name, schema: StoredPositionSchema },
      { name: StoredPendingOrder.name, schema: StoredPendingOrderSchema },
      { name: StoredPositionEvent.name, schema: StoredPositionEventSchema },
      { name: AccountSyncLog.name, schema: AccountSyncLogSchema },
    ]),
  ],
  controllers: [PositionController],
  providers: [
    PositionRepository,
    PositionOwnerSnapshotService,
    MrpcWebSocketService,
    PositionGateway,
    PositionEventProcessor,
    PositionSyncService,
    PositionService,
    PositionAccountCoordinator,
    {
      provide: 'POSITION_BOOTSTRAP',
      useFactory: (coordinator: PositionAccountCoordinator) => {
        registerPositionMonitor(coordinator);
        return coordinator;
      },
      inject: [PositionAccountCoordinator],
    },
    {
      provide: 'POSITION_MONITOR_TEARDOWN',
      useFactory: (coordinator: PositionAccountCoordinator) => {
        return () => unregisterPositionMonitor(coordinator);
      },
      inject: [PositionAccountCoordinator],
    },
  ],
  exports: [PositionAccountCoordinator, PositionService, PositionSyncService],
})
export class PositionModule {}