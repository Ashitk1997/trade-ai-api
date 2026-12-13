import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Api } from 'telegram/tl';
import { TelegramAlertService } from '../auto-trade/telegram-alert.service';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import { telegramChatIdsMatch } from './telegram-chat-id.util';
import { buildBotRelayMessage } from './telegram-bot-relay.util';

type ForwardSettings = { enabled: boolean; destinationChatId: string };

@Injectable()
export class TelegramGroupMessageForwardService {
  private readonly logger = new Logger(TelegramGroupMessageForwardService.name);
  private readonly settingsCache = new Map<string, { expires: number; row: ForwardSettings }>();
  constructor(
    private readonly telegram: TelegramAlertService,
    @InjectModel(TelegramUserLink.name)
    private readonly links: Model<TelegramUserLink>,
  ) {}

  invalidateOwner(ownerId: string): void {
    this.settingsCache.delete(ownerId);
  }

  assertBotConfigured(): void {
    if (!this.telegram.hasBotToken()) {
      throw new ServiceUnavailableException('TELEGRAM_BOT_TOKEN is required for message forwarding.');
    }
  }

  async maybeForwardLive(
    ownerId: string,
    fromChatId: string,
    message: Api.Message,
  ): Promise<void> {
    const settings = await this.resolveSettings(ownerId);
    if (!settings.enabled || !settings.destinationChatId) return;
    if (telegramChatIdsMatch(fromChatId, settings.destinationChatId)) return;
    if (!message.id) return;

    try {
      const relay = await buildBotRelayMessage(message, fromChatId);
      await this.telegram.sendRelayedMessage(settings.destinationChatId, relay);
      if (relay.text?.trim()) this.telegram.sendVoiceForText(settings.destinationChatId, relay.text);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Forward failed owner ${ownerId} ${fromChatId}→${settings.destinationChatId}: ${msg}`);
    }
  }

  private async resolveSettings(ownerId: string): Promise<ForwardSettings> {
    const cached = this.settingsCache.get(ownerId);
    if (cached && cached.expires > Date.now()) return cached.row;

    const link = await this.links
      .findOne({ ownerId: new Types.ObjectId(ownerId) })
      .select('status forwardMessagesEnabled forwardMessagesToChatId')
      .lean()
      .exec();

    const row: ForwardSettings = {
      enabled:
        link?.status === 'connected' &&
        Boolean(link.forwardMessagesEnabled) &&
        Boolean(link.forwardMessagesToChatId?.trim()),
      destinationChatId: (link?.forwardMessagesToChatId ?? '').trim(),
    };
    this.settingsCache.set(ownerId, { expires: Date.now() + 15_000, row });
    return row;
  }
}