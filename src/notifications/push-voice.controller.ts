import { Controller, Get, NotFoundException, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PushVoiceCacheService } from './push-voice-cache.service';

const FOREX_REFERENCE = join(process.cwd(), 'assets', 'voice', 'priyjit-forex-alert-reference.mp3');

/** Short-lived MP3 clips for push voice (UUID URLs, no auth). */
@Controller('notifications/voice')
export class PushVoiceController {
  constructor(private readonly cache: PushVoiceCacheService) {}

  /** User-provided reference clip (compare A/B on web/mobile). */
  @Get('reference/forex-alert')
  forexReference(@Res() res: Response): void {
    try {
      const buf = readFileSync(FOREX_REFERENCE);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.send(buf);
    } catch {
      throw new NotFoundException('Reference voice sample is not installed.');
    }
  }

  @Get(':clipId')
  streamClip(@Param('clipId') clipId: string, @Res() res: Response): void {
    if (clipId === 'reference' || clipId.startsWith('reference/')) {
      throw new NotFoundException('Use /notifications/voice/reference/forex-alert for the sample clip.');
    }
    const buf = this.cache.get(clipId);
    if (!buf) {
      throw new NotFoundException('Voice clip expired or not found.');
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  }
}