import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { User, UserSchema } from '../users/user.schema';
import { SymbolSettings, SymbolSettingsSchema } from './symbol-settings.schema';
import { SymbolAccessService } from './symbol-access.service';
import { OwnerSymbolsController, SymbolsController } from './symbols.controller';

/** Global so order paths (broker accounts, auto-trade) can check symbol access without import cycles. */
@Global()
@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: SymbolSettings.name, schema: SymbolSettingsSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [SymbolsController, OwnerSymbolsController],
  providers: [SymbolAccessService],
  exports: [SymbolAccessService],
})
export class SymbolsModule {}
