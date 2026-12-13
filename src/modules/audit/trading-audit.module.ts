import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../../auth/auth.module';
import { TradingAuditController } from './trading-audit.controller';
import { TradingAuditInterceptor } from './trading-audit.interceptor';
import { TradingAuditLog, TradingAuditLogSchema } from './trading-audit.schema';
import { TradingAuditService } from './trading-audit.service';

/** Global so any controller can use @UseInterceptors(TradingAuditInterceptor). */
@Global()
@Module({
  imports: [AuthModule, MongooseModule.forFeature([{ name: TradingAuditLog.name, schema: TradingAuditLogSchema }])],
  controllers: [TradingAuditController],
  providers: [TradingAuditService, TradingAuditInterceptor],
  exports: [TradingAuditService, TradingAuditInterceptor],
})
export class TradingAuditModule {}
