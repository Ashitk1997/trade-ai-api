import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../../users/user.schema';
import { SettingsService } from './settings.service';
import { AlertSettingsDoc, AlertSettingsSchema } from './schemas/alert-settings.schema';

@Module({
  imports: [
    AuthModule,
    MongooseModule.forFeature([
      { name: AlertSettingsDoc.name, schema: AlertSettingsSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class FusionAgentSettingsModule {}