import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { messageLooksLikeTradeSignal } from './parse-telegram-group-signal.util';
import { telegramChatIdAliases } from './telegram-chat-id.util';
import { resolveTelegramChatEntity } from './telegram-entity-resolver';
import { TelegramGroupSignalIngestService } from './telegram-group-signal-ingest.service';
import { TelegramMonitoredGroup } from './schemas/telegram-monitored-group.schema';
import { TelegramMtprotoClientService } from './telegram-mtproto-client.service';
import { telegramMessageText } from './telegram-message-text.util';

@Injectable()
export class TelegramHistoryImportService {
  private readonly logger = new Logger(TelegramHistoryImportService.name);
  private readonly importing = new Set<string>();

  constructor(
    private readonly mtproto: TelegramMtprotoClientService,
    private readonly ingest: TelegramGroupSignalIngestService,
    @InjectModel(TelegramMonitoredGroup.name)
    private readonly groups: Model<TelegramMonitoredGroup>,
  ) {}

  async importHistory(ownerId: string, chatId: string, limit?: number): Promise<{ processed: number }> {
    const normalizedChatId = chatId.trim();
    const key = `${ownerId}:${normalizedChatId}`;
    if (this.importing.has(key)) {
      return { processed: 0 };
    }
    this.importing.add(key);
    try {
      const ownerOid = new Types.ObjectId(ownerId);
      const aliases = telegramChatIdAliases(normalizedChatId);
      const row = await this.groups
        .findOne({ ownerId: ownerOid, chatId: { $in: aliases } })
        .exec();
      if (!row) {
        throw new NotFoundException(
          'This group is not in your monitored list. Run Discover groups and save it first.',
        );
      }

      const cap = Math.min(500, Math.max(1, limit ?? row.historyImportLimit ?? 100));
      const client = await this.mtproto.getClient(ownerId);
      const entity = await resolveTelegramChatEntity(client, row.chatId);
      const messages = await client.getMessages(entity, { limit: cap });

      const ordered = [...messages].sort((a, b) => {
        const ad = typeof a.date === 'number' ? a.date : 0;
        const bd = typeof b.date === 'number' ? b.date : 0;
        return ad - bd;
      });

      let processed = 0;
      for (const message of ordered) {
        const text = telegramMessageText(message);
        if (!text || message.id === undefined) continue;
        if (!messageLooksLikeTradeSignal(text)) continue;
        const senderId = message.senderId ? String(message.senderId) : 'unknown';
        const ts = typeof message.date === 'number' ? message.date : 0;

        try {
          const saved = await this.ingest.ingest({
            ownerId,
            groupId: row.chatId,
            groupName: row.title,
            messageId: message.id,
            senderId,
            messageTimestamp: ts,
            text,
            ingestKind: 'history',
            replyToMessageId: message.replyToMsgId,
          });
          if (saved) processed += 1;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          if (msg.includes('E11000')) continue;
          this.logger.warn(`History ingest skip ${row.chatId}/${message.id}: ${msg}`);
        }
      }

      row.lastHistoryImportAt = new Date();
      await row.save();
      this.logger.log(`History import · ${row.title} · ${processed} valid signals from ${cap} messages`);
      return { processed };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.error(`History import failed (${normalizedChatId}): ${msg}`);
      if (msg.includes('TELEGRAM') || msg.includes('not connected')) {
        throw new ServiceUnavailableException(msg);
      }
      if (
        msg.includes('Could not resolve') ||
        msg.includes('Could not find the input entity') ||
        msg.includes('PEER_ID_INVALID')
      ) {
        throw new BadRequestException(
          'Telegram cannot access this chat. Open the group in the Telegram app, run Discover groups, then try again.',
        );
      }
      throw new BadRequestException(`History import failed: ${msg}`);
    } finally {
      this.importing.delete(key);
    }
  }
}