import { Body, Controller, Delete, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard, AuthenticatedRequest } from '../auth/auth.guard';
import { RegisterPushDeviceDto, UnregisterPushDeviceDto } from './dto/register-push-device.dto';
import { MarkNotificationsReadDto } from './dto/mark-notifications-read.dto';
import { TestPushDto } from './dto/test-push.dto';
import { NotificationsService } from './notifications.service';
import { PushNotificationService } from './push-notification.service';

@Controller('notifications')
@UseGuards(AuthGuard)
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly push: PushNotificationService,
  ) {}

  @Get('feed')
  feed(@Req() request: AuthenticatedRequest, @Query('limit') limit?: string) {
    const parsed = limit?.trim() ? Number.parseInt(limit, 10) : undefined;
    return this.notifications.feed(request.user.id, Number.isFinite(parsed) ? parsed : undefined);
  }

  @Post('read')
  markRead(@Req() request: AuthenticatedRequest, @Body() body: MarkNotificationsReadDto) {
    return this.notifications.markRead(request.user.id, body.ids ?? []);
  }

  @Post('push/register')
  registerPush(@Req() request: AuthenticatedRequest, @Body() body: RegisterPushDeviceDto) {
    return this.push.registerDevice(request.user.id, body);
  }

  @Delete('push/register')
  unregisterPush(@Req() request: AuthenticatedRequest, @Body() body: UnregisterPushDeviceDto) {
    return this.push.unregisterDevice(request.user.id, body.token);
  }

  /** Send test FCM to your registered web/mobile tokens (auth required). */
  @Post('push/test')
  testPush(@Req() request: AuthenticatedRequest, @Body() body: TestPushDto) {
    return this.push.sendTestPush(request.user.id, {
      title: body.title,
      body: body.body,
      kind: body.kind,
      soundProfile: body.soundProfile,
    });
  }
}