import type { TelegramClient } from 'telegram';
import { utils } from 'telegram';
import { telegramChatIdAliases, telegramChatIdsMatch } from './telegram-chat-id.util';

export { telegramChatIdsMatch } from './telegram-chat-id.util';

/**
 * GramJS throws when the peer is missing from cache. Retry aliases, then scan dialogs.
 */
export async function resolveTelegramChatEntity(client: TelegramClient, chatId: string) {
  const errors: string[] = [];
  for (const alias of telegramChatIdAliases(chatId)) {
    try {
      return await client.getEntity(alias);
    } catch (error) {
      errors.push(`${alias}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (/^-?\d+$/.test(alias) && Math.abs(Number(alias)) <= Number.MAX_SAFE_INTEGER) {
      try {
        return await client.getEntity(Number(alias));
      } catch (error) {
        errors.push(`number ${alias}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  for await (const dialog of client.iterDialogs({ limit: 400 })) {
    const entity = dialog.entity;
    if (!entity) continue;
    const peerId = String(utils.getPeerId(entity, true));
    if (telegramChatIdsMatch(chatId, peerId)) {
      return entity;
    }
  }

  const tail = errors[0] ?? 'unknown';
  throw new Error(
    `Could not resolve Telegram chat "${chatId}". Open the group in Telegram, tap Discover groups, then retry. (${tail})`,
  );
}