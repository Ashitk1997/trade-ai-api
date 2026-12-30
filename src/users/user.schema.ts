import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type UserDocument = HydratedDocument<User>;

@Schema({ timestamps: true, collection: 'users' })
export class User {
  /** Optional: a customer signs up with an email, a mobile number (phone) or both. Unique when present. */
  @Prop({ lowercase: true, trim: true })
  email?: string;

  @Prop({ required: true, select: false })
  passwordHash!: string;

  @Prop({ enum: ['user', 'admin', 'super_admin'], default: 'user', required: true })
  role!: 'user' | 'admin' | 'super_admin';

  /** Banned by the owner: no login, signed out of every app, everything stopped (AccountBanService). */
  @Prop({ default: false })
  suspended!: boolean;

  /** Owner's note on the ban; never shown to the user. */
  @Prop({ trim: true, maxlength: 300 })
  banReason?: string;

  @Prop({ type: Date })
  bannedAt?: Date;

  @Prop()
  bannedBy?: string;

  /** Whether the user is told the account is blocked; without it the app acts as on an ended session. */
  @Prop()
  banShowMessage?: boolean;

  // ── Profile (all optional, edited by the user on /profile) ──

  @Prop({ trim: true, maxlength: 80 })
  fullName?: string;

  /** Mobile number, stored as +<country><number> (see normalizePhone). Also a login id; one account per number. */
  @Prop({ trim: true, maxlength: 24 })
  phone?: string;

  @Prop({ trim: true, maxlength: 60 })
  country?: string;

  @Prop({ trim: true, maxlength: 60 })
  city?: string;

  /** IANA zone, e.g. Asia/Kolkata. */
  @Prop({ trim: true, maxlength: 64 })
  timezone?: string;

  /** YYYY-MM-DD. */
  @Prop({ trim: true, maxlength: 10 })
  dateOfBirth?: string;

  /** Without the leading @. */
  @Prop({ trim: true, maxlength: 32 })
  telegramUsername?: string;

  /** App language for help text: en | mr | hi. Missing = en. */
  @Prop({ enum: ['en', 'mr', 'hi'] })
  language?: string;

  /** Small square photo as a data URL (resized on the device before upload). Never selected by default. */
  @Prop({ select: false })
  avatarDataUrl?: string;

  /** Changes when the photo changes; clients use it to refresh a cached photo. */
  @Prop()
  avatarUpdatedAt?: Date;

  /** Symbols this user switched off (from the owner's enabled list). New trades on them are refused. */
  @Prop({ type: [String], default: undefined })
  disabledSymbols?: string[];

  /** Owner's exceptions to the strategy list for everybody ("FOREX:GOLD_SCALP"). */
  @Prop({ type: [{ _id: false, key: { type: String, required: true }, enabled: { type: Boolean, required: true } }], default: undefined })
  strategyOverrides?: Array<{ key: string; enabled: boolean }>;

  /** The owner opened the Telegram group settings for this customer. Missing = closed. */
  @Prop()
  telegramSettings?: boolean;
}

export const UserSchema = SchemaFactory.createForClass(User);

/** Replaces the old email_1 index (unique for every row) so accounts without an email are allowed. */
export const USER_EMAIL_INDEX = 'email_unique_present';
UserSchema.index({ email: 1 }, { name: USER_EMAIL_INDEX, unique: true, partialFilterExpression: { email: { $type: 'string' } } });
/** Not unique in the database (older profiles may share a number); AuthService/ProfileService keep it one-per-account. */
UserSchema.index({ phone: 1 }, { name: 'phone_lookup', sparse: true });