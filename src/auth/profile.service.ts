import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { compare, hash } from 'bcryptjs';
import { Model, Types } from 'mongoose';
import { User } from '../users/user.schema';
import { normalizePhone } from '../users/phone.util';
import { ChangePasswordDto, UpdateProfileDto } from './dto/profile.dto';
import { decodeAvatar, isValidBirthDate, isValidTimeZone, normalizeTelegramUsername, PROFILE_FIELDS } from './profile.util';

const PUBLIC_FIELDS = `_id email role createdAt avatarUpdatedAt ${PROFILE_FIELDS.join(' ')}`;

/** The signed-in user's own profile, photo and password. Every method acts on `userId` only. */
@Injectable()
export class ProfileService {
  constructor(@InjectModel(User.name) private readonly users: Model<User>) {}

  async get(userId: string) {
    const row = await this.users.findById(userId).select(`${PUBLIC_FIELDS} +avatarDataUrl`).lean().exec();
    if (!row) throw new NotFoundException('User not found.');
    return this.view(row as unknown as Record<string, unknown>);
  }

  async update(userId: string, input: UpdateProfileDto) {
    const set: Record<string, string> = {};
    const unset: Record<string, ''> = {};
    for (const key of PROFILE_FIELDS) {
      const raw = input[key];
      if (raw === undefined) continue;
      let value = (raw ?? '').trim();
      if (key === 'telegramUsername') value = normalizeTelegramUsername(value);
      if (key === 'phone') value = await this.checkedPhone(userId, value);
      if (value && key === 'timezone' && !isValidTimeZone(value)) throw new BadRequestException('Unknown time zone.');
      if (value && key === 'dateOfBirth' && !isValidBirthDate(value)) throw new BadRequestException('Date of birth must be a real past date.');
      if (value) set[key] = value;
      else unset[key] = '';
    }
    await this.users.updateOne({ _id: userId }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) });
    return this.get(userId);
  }

  async setAvatar(userId: string, dataUrl: string) {
    if (!decodeAvatar(dataUrl)) throw new BadRequestException('Photo must be a JPG, PNG or WEBP image under 300 KB.');
    await this.users.updateOne({ _id: userId }, { $set: { avatarDataUrl: dataUrl, avatarUpdatedAt: new Date() } });
    return this.get(userId);
  }

  async removeAvatar(userId: string) {
    await this.users.updateOne({ _id: userId }, { $unset: { avatarDataUrl: '' }, $set: { avatarUpdatedAt: new Date() } });
    return this.get(userId);
  }

  /** The photo bytes, for an <img> tag. */
  async avatar(userId: string) {
    const row = await this.users.findById(userId).select('+avatarDataUrl').lean().exec();
    const decoded = row?.avatarDataUrl ? decodeAvatar(row.avatarDataUrl) : null;
    if (!decoded) throw new NotFoundException('No photo.');
    return decoded;
  }

  async changePassword(userId: string, input: ChangePasswordDto) {
    const user = await this.users.findById(userId).select('+passwordHash').exec();
    if (!user) throw new NotFoundException('User not found.');
    if (!(await compare(input.currentPassword, user.passwordHash))) {
      throw new UnauthorizedException('Current password is wrong.');
    }
    if (input.currentPassword === input.newPassword) {
      throw new BadRequestException('The new password must be different from the current one.');
    }
    user.passwordHash = await hash(input.newPassword, 12);
    await user.save();
    return { ok: true };
  }

  /**
   * The mobile number is also a login id: stored as +<country><number>, one account per number,
   * and it cannot be removed from an account that has no email (nothing would be left to sign in with).
   */
  private async checkedPhone(userId: string, raw: string): Promise<string> {
    if (!raw) {
      const me = await this.users.findById(userId).select('email').lean().exec();
      if (!me?.email) throw new BadRequestException('Your account has no email, so the mobile number is needed to sign in.');
      return '';
    }
    const phone = normalizePhone(raw);
    if (!phone) throw new BadRequestException('Enter a valid mobile number: 10 digits, or with a country code such as +44.');
    if (await this.users.exists({ phone, _id: { $ne: new Types.ObjectId(userId) } })) {
      throw new ConflictException('This mobile number is already used by another account.');
    }
    return phone;
  }

  private view(row: Record<string, unknown>) {
    const out: Record<string, unknown> = {
      id: String(row._id),
      email: (row.email as string | undefined) ?? '',
      role: row.role,
      createdAt: row.createdAt,
      avatarUpdatedAt: row.avatarUpdatedAt ?? null,
      avatarDataUrl: (row.avatarDataUrl as string | undefined) ?? null,
    };
    for (const key of PROFILE_FIELDS) out[key] = (row[key] as string | undefined) ?? '';
    return out;
  }
}
