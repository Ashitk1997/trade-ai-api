import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AdminGuard } from './admin.guard';
import { SuperAdminGuard } from './super-admin.guard';
import { AuthService } from './auth.service';
import { ProfileController } from './profile.controller';
import { ProfileService } from './profile.service';
import { SuperAdminSeedService } from './super-admin-seed.service';
import { User, UserSchema } from '../users/user.schema';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: { expiresIn: config.getOrThrow<number>('JWT_ACCESS_TOKEN_TTL_SECONDS') },
      }),
    }),
  ],
  controllers: [AuthController, ProfileController],
  providers: [AuthService, ProfileService, AuthGuard, AdminGuard, SuperAdminGuard, SuperAdminSeedService],
  exports: [AuthGuard, AdminGuard, SuperAdminGuard, JwtModule],
})
export class AuthModule {}