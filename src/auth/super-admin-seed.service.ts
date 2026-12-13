import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { hash } from 'bcryptjs';
import { Model } from 'mongoose';
import { User } from '../users/user.schema';
import { planSuperAdminSeed } from './super-admin-seed.util';

/**
 * Creates the default super admin at start from SUPER_ADMIN_SEED_EMAIL / SUPER_ADMIN_SEED_PASSWORD.
 * If a user with that email already exists, nothing is changed (not the password, not the role).
 * Safe with several processes: the unique email index decides, and a duplicate is treated as "exists".
 */
@Injectable()
export class SuperAdminSeedService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SuperAdminSeedService.name);

  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap() {
    try {
      await this.seed();
    } catch (error) {
      // Never block the API from starting because of the seed.
      this.logger.error(`Super admin seed failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async seed(): Promise<'not_configured' | 'invalid' | 'exists' | 'created'> {
    const plan = planSuperAdminSeed(
      this.config.get<string>('SUPER_ADMIN_SEED_EMAIL'),
      this.config.get<string>('SUPER_ADMIN_SEED_PASSWORD'),
    );
    if (plan.action === 'skip') return 'not_configured';
    if (plan.action === 'invalid') {
      this.logger.warn(`Super admin seed skipped: ${plan.reason}.`);
      return 'invalid';
    }

    if (await this.users.exists({ email: plan.email }).exec()) {
      this.logger.log(`Super admin seed: ${plan.email} already exists; left unchanged.`);
      return 'exists';
    }

    const passwordHash = await hash(plan.password, 12);
    try {
      await this.users.create({ email: plan.email, passwordHash, role: 'super_admin' });
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) {
        this.logger.log(`Super admin seed: ${plan.email} already exists; left unchanged.`);
        return 'exists';
      }
      throw error;
    }
    this.logger.log(`Super admin seed: created ${plan.email}. Remove SUPER_ADMIN_SEED_PASSWORD from .env once you have logged in.`);
    return 'created';
  }
}
