import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type UserDocument = HydratedDocument<User>;

@Schema({ timestamps: true, collection: 'users' })
export class User {
  @Prop({ required: true, lowercase: true, trim: true, unique: true, index: true })
  email!: string;

  @Prop({ required: true, select: false })
  passwordHash!: string;

  @Prop({ enum: ['user', 'admin', 'super_admin'], default: 'user', required: true })
  role!: 'user' | 'admin' | 'super_admin';

  @Prop({ default: false })
  suspended!: boolean;

  // ── Profile (all optional, edited by the user on /profile) ──

  @Prop({ trim: true, maxlength: 80 })
  fullName?: string;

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

  /** Small square photo as a data URL (resized on the device before upload). Never selected by default. */
  @Prop({ select: false })
  avatarDataUrl?: string;

  /** Changes when the photo changes; clients use it to refresh a cached photo. */
  @Prop()
  avatarUpdatedAt?: Date;

  /** Symbols this user switched off (from the owner's enabled list). New trades on them are refused. */
  @Prop({ type: [String], default: undefined })
  disabledSymbols?: string[];
}

export const UserSchema = SchemaFactory.createForClass(User);