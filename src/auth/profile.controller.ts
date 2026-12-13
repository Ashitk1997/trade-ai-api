import { Body, Controller, Delete, Get, Patch, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { AuthGuard, AuthenticatedRequest } from './auth.guard';
import { AuthService } from './auth.service';
import { ChangeEmailDto, ChangePasswordDto, UpdateAvatarDto, UpdateProfileDto } from './dto/profile.dto';
import { ProfileService } from './profile.service';

/** The signed-in user's own profile. No route here takes a user id: it is always the caller. */
@Controller('users/me')
@UseGuards(AuthGuard)
export class ProfileController {
  constructor(
    private readonly profile: ProfileService,
    private readonly auth: AuthService,
  ) {}

  @Get('profile')
  get(@Req() req: AuthenticatedRequest) {
    return this.profile.get(req.user.id);
  }

  @Patch('profile')
  update(@Req() req: AuthenticatedRequest, @Body() body: UpdateProfileDto) {
    return this.profile.update(req.user.id, body);
  }

  @Put('avatar')
  setAvatar(@Req() req: AuthenticatedRequest, @Body() body: UpdateAvatarDto) {
    return this.profile.setAvatar(req.user.id, body.dataUrl);
  }

  @Delete('avatar')
  removeAvatar(@Req() req: AuthenticatedRequest) {
    return this.profile.removeAvatar(req.user.id);
  }

  @Get('avatar')
  async avatar(@Req() req: AuthenticatedRequest, @Res() res: Response) {
    const { mime, bytes } = await this.profile.avatar(req.user.id);
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(bytes);
  }

  /** Returns the profile and a new access token (the token carries the account's contact). */
  @Post('email')
  async changeEmail(@Req() req: AuthenticatedRequest, @Body() body: ChangeEmailDto) {
    const session = await this.auth.changeEmail(req.user.id, body);
    return { profile: await this.profile.get(req.user.id), accessToken: session.accessToken };
  }

  @Post('password')
  changePassword(@Req() req: AuthenticatedRequest, @Body() body: ChangePasswordDto) {
    return this.profile.changePassword(req.user.id, body);
  }
}
