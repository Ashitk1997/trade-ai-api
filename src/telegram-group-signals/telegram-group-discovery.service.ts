import { Injectable, Logger } from '@nestjs/common';
import { TelegramClient } from 'telegram';
import { Api } from 'telegram/tl';
import { utils } from 'telegram';
import type { Dialog } from 'telegram/tl/custom/dialog';
import { TelegramMtprotoClientService } from './telegram-mtproto-client.service';
import { canonicalTelegramStorageChatId } from './telegram-chat-id.util';

export type TelegramGroupOption = {
  chatId: string;
  title: string;
  username?: string;
  membersCount?: number;
  kind: 'group' | 'supergroup' | 'channel';
  isOwnGroup: boolean;
};

@Injectable()
export class TelegramGroupDiscoveryService {
  private readonly logger = new Logger(TelegramGroupDiscoveryService.name);

  constructor(private readonly mtproto: TelegramMtprotoClientService) {}

  async listGroups(ownerId: string): Promise<TelegramGroupOption[]> {
    const client = await this.mtproto.getClient(ownerId);
    const rows = await this.scanDialogs(client);
    this.logger.log(`Discovered ${rows.length} Telegram chats for owner ${ownerId}`);
    return rows;
  }

  /** Groups/channels you created (forward destination candidates). */
  async listOwnGroups(ownerId: string): Promise<TelegramGroupOption[]> {
    const all = await this.listGroups(ownerId);
    return all.filter((row) => row.isOwnGroup);
  }

  /** Resolve @username, t.me link, or numeric id to a GramJS peer chat id. */
  async resolveChatId(ownerId: string, raw: string): Promise<{ chatId: string; title: string }> {
    const client = await this.mtproto.getClient(ownerId);
    const hint = raw.trim();
    if (!hint) throw new Error('Chat id or @username is required.');
    const entityHint =
      hint.includes('t.me/') || hint.includes('telegram.me/')
        ? hint
        : hint.startsWith('@') || /^-?\d+$/.test(hint)
          ? hint
          : `@${hint}`;
    const entity = await client.getEntity(entityHint);
    if (entity instanceof Api.User) {
      throw new Error('Destination must be a group or channel, not a private user.');
    }
    const chatId = canonicalTelegramStorageChatId(String(utils.getPeerId(entity, true)));
    const base =
      'title' in entity && entity.title
        ? String(entity.title)
        : 'username' in entity && entity.username
          ? `@${entity.username}`
          : chatId;
    const kind =
      entity instanceof Api.Chat
        ? 'group'
        : entity instanceof Api.Channel
          ? entity.broadcast
            ? 'channel'
            : 'supergroup'
          : 'supergroup';
    const title = kind === 'channel' ? `${base} (channel)` : base;
    return { chatId, title };
  }

  private async scanDialogs(client: TelegramClient): Promise<TelegramGroupOption[]> {
    const map = new Map<string, TelegramGroupOption>();
    const passes: Array<{ archived?: boolean }> = [{}, { archived: true }];

    for (const pass of passes) {
      try {
        for await (const dialog of client.iterDialogs(pass)) {
          const row = this.dialogToOption(dialog);
          if (!row) continue;
          const key = canonicalTelegramStorageChatId(row.chatId);
          const prev = map.get(key);
          if (!prev || row.isOwnGroup) {
            map.set(key, { ...row, chatId: key });
          }
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Dialog scan pass ${JSON.stringify(pass)}: ${msg}`);
        throw error;
      }
    }

    return [...map.values()].sort((a, b) => a.title.localeCompare(b.title));
  }

  private dialogToOption(dialog: Dialog): TelegramGroupOption | undefined {
    const entity = dialog.entity;
    if (!entity) return undefined;
    if (entity instanceof Api.ChatForbidden || entity instanceof Api.ChannelForbidden) {
      return undefined;
    }

    let kind: TelegramGroupOption['kind'] | undefined;
    if (entity instanceof Api.Chat) {
      if (entity.migratedTo) return undefined;
      kind = 'group';
    } else if (entity instanceof Api.Channel) {
      kind = entity.broadcast ? 'channel' : 'supergroup';
    } else {
      return undefined;
    }

    const chatId = utils.getPeerId(entity, true);
    if (!chatId) return undefined;

    const baseTitle = dialog.title ?? dialog.name ?? String(chatId);
    const title = kind === 'channel' ? `${baseTitle} (channel)` : baseTitle;
    const isOwnGroup = 'creator' in entity && Boolean(entity.creator);

    return {
      chatId: String(chatId),
      title,
      username: 'username' in entity ? entity.username ?? undefined : undefined,
      membersCount: 'participantsCount' in entity ? entity.participantsCount : undefined,
      kind,
      isOwnGroup,
    };
  }
}