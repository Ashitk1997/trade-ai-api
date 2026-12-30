import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccessController, OwnerAccessController } from './access.controller';

@Module({ imports: [AuthModule], controllers: [AccessController, OwnerAccessController] })
export class AccessApiModule {}
