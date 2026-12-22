import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { compare, hash } from 'bcryptjs';
import { BLOCKED_MESSAGE, setAccountBlockLookup } from './account-block';
import { Model } from 'mongoose';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { User, UserDocument } from '../users/user.schema';
import { parseSuperAdminEmails } from '../users/user-role';
import { looksLikeEmail, normalizePhone } from '../users/phone.util';

const INVALID_LOGIN = 'Invalid email/mobile number or password.';
const INVALID_PHONE = 'Enter a valid mobile number: 10 digits, or with a country code such as +44.';

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  /**
   * One-time upgrades for login by mobile number:
   * - the old email_1 index was unique for every row, which blocks more than one account without an email;
   * - phone numbers saved before are rewritten to +<country><number> so they can be used to sign in.
   */
  async onModuleInit() {
    setAccountBlockLookup(async (userId) => {
      if (!/^[a-f0-9]{24}$/i.test(userId)) return null;
      const user = await this.users.findById(userId).select('suspended banShowMessage').lean().exec();
      return user?.suspended ? { showMessage: user.banShowMessage !== false } : null;
    });
    try {
      const indexes = await this.users.collection.indexes();
      if (indexes.some((i) => i.name === 'email_1')) {
        await this.users.collection.dropIndex('email_1');
        this.logger.log('Replaced users.email_1 with a unique index that allows accounts without an email.');
      }
      await this.users.createIndexes();
    } catch (error) {
      this.logger.warn(`User index upgrade failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const rows = await this.users
        .find({ phone: { $exists: true, $nin: [null, ''], $not: /^\+\d{8,15}$/ } })
        .select('_id phone')
        .lean()
        .exec();
      let fixed = 0;
      for (const row of rows) {
        const phone = normalizePhone(row.phone);
        if (phone && phone !== row.phone) {
          await this.users.updateOne({ _id: row._id }, { $set: { phone } });
          fixed += 1;
        }
      }
      if (fixed) this.logger.log(`Normalized ${fixed} saved mobile number(s) for login.`);
    } catch (error) {
      this.logger.warn(`Phone normalization failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Email, mobile number, or both: at least one is required. */
  async register(input: RegisterDto) {
    const email = input.email?.trim().toLowerCase() || undefined;
    const rawPhone = input.phone?.trim() || undefined;
    const phone = rawPhone ? normalizePhone(rawPhone) : null;
    if (rawPhone && !phone) throw new BadRequestException(INVALID_PHONE);
    if (!email && !phone) throw new BadRequestException('Enter an email address or a mobile number.');
    if (phone && (await this.users.exists({ phone }))) {
      throw new ConflictException('An account with this mobile number already exists.');
    }

    const passwordHash = await hash(input.password, 12);
    const superEmails = parseSuperAdminEmails(this.config.get<string>('SUPER_ADMIN_EMAILS'));
    const role = email && superEmails.has(email) ? 'super_admin' : 'user';

    try {
      const user = await this.users.create({ ...(email ? { email } : {}), ...(phone ? { phone } : {}), passwordHash, role });
      return this.issueToken(user);
    } catch (error) {
      if (this.isDuplicateKey(error)) {
        throw new ConflictException('An account with this email already exists.');
      }
      throw error;
    }
  }

  /** `identifier` (or `email`, from older apps) is an email or a mobile number. */
  async login(input: LoginDto) {
    const identifier = (input.identifier ?? input.email ?? '').trim();
    if (!identifier) throw new BadRequestException('Enter your email or mobile number.');

    let user: UserDocument | null = null;
    if (looksLikeEmail(identifier)) {
      user = await this.users.findOne({ email: identifier.toLowerCase() }).select('+passwordHash').exec();
    } else {
      const phone = normalizePhone(identifier);
      if (!phone) throw new UnauthorizedException(INVALID_LOGIN);
      const matches = await this.users.find({ phone }).select('+passwordHash').limit(2).exec();
      if (matches.length > 1) {
        throw new UnauthorizedException(
          'This mobile number is on more than one account. Sign in with your email, then change the number in Profile.',
        );
      }
      user = matches[0] ?? null;
    }

    if (!user || !(await compare(input.password, user.passwordHash))) {
      throw new UnauthorizedException(INVALID_LOGIN);
    }
    if (user.suspended) {
      // Without the owner's message it looks like a wrong password.
      throw new UnauthorizedException(user.banShowMessage === false ? INVALID_LOGIN : BLOCKED_MESSAGE);
    }

    return this.issueToken(user);
  }

  async findPublicUser(userId: string) {
    return this.users
      .findById(userId)
      .select('_id email phone role suspended createdAt fullName avatarUpdatedAt')
      .lean()
      .exec();
  }

  /**
   * Adds, changes or removes the account's email (also a login id), after checking the password.
   * Returns a fresh session token, since the token carries the account's contact.
   */
  async changeEmail(userId: string, input: { email: string; currentPassword: string }) {
    const user = await this.users.findById(userId).select('+passwordHash').exec();
    if (!user) throw new UnauthorizedException('Sign in again.');
    if (!(await compare(input.currentPassword, user.passwordHash))) {
      throw new UnauthorizedException('Current password is wrong.');
    }
    const email = input.email.trim().toLowerCase();
    if (email === (user.email ?? '')) throw new BadRequestException('That is already your email.');

    if (!email) {
      if (!user.phone) throw new BadRequestException('Add a mobile number first: the account needs an email or a mobile number to sign in.');
      await this.users.updateOne({ _id: user._id }, { $unset: { email: '' } });
    } else {
      // Owner addresses (SUPER_ADMIN_EMAILS) cannot be taken by another account.
      const superEmails = parseSuperAdminEmails(this.config.get<string>('SUPER_ADMIN_EMAILS'));
      if (superEmails.has(email) && user.role !== 'super_admin') {
        throw new ConflictException('This email cannot be used. Choose another one.');
      }
      if (await this.users.exists({ email, _id: { $ne: user._id } })) {
        throw new ConflictException('This email is already used by another account.');
      }
      try {
        await this.users.updateOne({ _id: user._id }, { $set: { email } });
      } catch (error) {
        if (this.isDuplicateKey(error)) throw new ConflictException('This email is already used by another account.');
        throw error;
      }
    }
    const updated = await this.users.findById(userId).exec();
    return this.issueToken(updated!);
  }

  private issueToken(user: UserDocument) {
    const userId = user._id.toString();
    // `email` is the account's contact: its email, or its mobile number when it has no email.
    // Billing (orders, invoices) and older apps read this claim, so it is never empty.
    const contact = user.email || user.phone || '';
    const accessToken = this.jwt.sign({ sub: userId, email: contact, phone: user.phone, role: user.role });
    return {
      accessToken,
      tokenType: 'Bearer' as const,
      user: { id: userId, email: contact, phone: user.phone ?? null, role: user.role },
    };
  }

  private isDuplicateKey(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
  }
}
