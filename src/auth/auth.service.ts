import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { compare, hash } from 'bcryptjs';
import { Model } from 'mongoose';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { User, UserDocument } from '../users/user.schema';
import { parseSuperAdminEmails } from '../users/user-role';

@Injectable()
export class AuthService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async register(input: RegisterDto) {
    const email = input.email.trim().toLowerCase();
    const passwordHash = await hash(input.password, 12);
    const superEmails = parseSuperAdminEmails(this.config.get<string>('SUPER_ADMIN_EMAILS'));
    const role = superEmails.has(email) ? 'super_admin' : 'user';

    try {
      const user = await this.users.create({ email, passwordHash, role });
      return this.issueToken(user);
    } catch (error) {
      if (this.isDuplicateKey(error)) {
        throw new ConflictException('An account with this email already exists.');
      }
      throw error;
    }
  }

  async login(input: LoginDto) {
    const user = await this.users
      .findOne({ email: input.email.trim().toLowerCase() })
      .select('+passwordHash')
      .exec();

    if (!user || !(await compare(input.password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    if (user.suspended) {
      throw new UnauthorizedException('This account is suspended. Contact support.');
    }

    return this.issueToken(user);
  }

  async findPublicUser(userId: string) {
    return this.users
      .findById(userId)
      .select('_id email role suspended createdAt fullName avatarUpdatedAt')
      .lean()
      .exec();
  }

  private issueToken(user: UserDocument) {
    const userId = user._id.toString();
    const accessToken = this.jwt.sign({ sub: userId, email: user.email, role: user.role });
    return {
      accessToken,
      tokenType: 'Bearer' as const,
      user: { id: userId, email: user.email, role: user.role },
    };
  }

  private isDuplicateKey(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
  }
}