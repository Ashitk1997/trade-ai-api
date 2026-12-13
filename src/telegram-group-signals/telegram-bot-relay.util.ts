import { Api } from 'telegram/tl';
import { resolveTelegramChatEntity } from './telegram-entity-resolver';

export type BotTextEntity = {
  type: string;
  offset: number;
  length: number;
  url?: string;
  language?: string;
  custom_emoji_id?: string;
};

export type BotRelayMessage = {
  text: string;
  entities: BotTextEntity[];
  media?: {
    method: 'sendPhoto' | 'sendVideo' | 'sendDocument' | 'sendAudio' | 'sendVoice' | 'sendAnimation' | 'sendSticker' | 'sendVideoNote';
    field: string;
    filename: string;
    mimeType: string;
    bytes: Buffer;
    spoiler?: boolean;
  };
};

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

function botEntities(entities: Api.TypeMessageEntity[] | undefined): BotTextEntity[] {
  return (entities ?? []).map((entity) => {
    const simple: Record<string, string> = {
      MessageEntityMention: 'mention',
      MessageEntityHashtag: 'hashtag',
      MessageEntityCashtag: 'cashtag',
      MessageEntityBotCommand: 'bot_command',
      MessageEntityUrl: 'url',
      MessageEntityEmail: 'email',
      MessageEntityPhone: 'phone_number',
      MessageEntityBold: 'bold',
      MessageEntityItalic: 'italic',
      MessageEntityUnderline: 'underline',
      MessageEntityStrike: 'strikethrough',
      MessageEntityCode: 'code',
      MessageEntitySpoiler: 'spoiler',
    };
    const base = { offset: entity.offset, length: entity.length };
    if (entity instanceof Api.MessageEntityTextUrl) return { ...base, type: 'text_link', url: entity.url };
    if (entity instanceof Api.MessageEntityMentionName) {
      return { ...base, type: 'text_link', url: `tg://user?id=${entity.userId}` };
    }
    if (entity instanceof Api.MessageEntityPre) return { ...base, type: 'pre', language: entity.language };
    if (entity instanceof Api.MessageEntityCustomEmoji) {
      return { ...base, type: 'custom_emoji', custom_emoji_id: String(entity.documentId) };
    }
    if (entity instanceof Api.MessageEntityBlockquote) {
      return { ...base, type: entity.collapsed ? 'expandable_blockquote' : 'blockquote' };
    }
    const type = simple[entity.className];
    if (!type) throw new Error(`Unsupported Telegram text entity: ${entity.className}`);
    return { ...base, type };
  });
}

export async function buildBotRelayMessage(message: Api.Message, sourceChatId: string): Promise<BotRelayMessage> {
  if (message.noforwards) throw new Error('Telegram message has forwarding protection enabled.');
  if (!message.chat) await message.getInputChat();
  let chat = await message.getChat();
  if ((!chat || (chat instanceof Api.Channel && chat.min)) && message.client) {
    chat = await resolveTelegramChatEntity(message.client, sourceChatId);
  }
  if (!(chat instanceof Api.Chat) && !(chat instanceof Api.Channel)) {
    throw new Error('Could not verify source chat forwarding protection.');
  }
  if (chat instanceof Api.Channel && chat.min) {
    throw new Error('Could not verify source channel forwarding protection.');
  }
  if (chat.noforwards) throw new Error('Telegram source chat has forwarding protection enabled.');

  const text = message.message ?? '';
  const entities = botEntities(message.entities);
  const media = message.media;
  if (!media || media instanceof Api.MessageMediaEmpty || media instanceof Api.MessageMediaWebPage) {
    if (!text) throw new Error('Message has no text to relay.');
    if (text.length > 4096) throw new Error('Message exceeds Telegram bot text limit.');
    return { text, entities };
  }
  if (message.ttlPeriod != null) throw new Error('Self-destructing media cannot be relayed.');
  if (text.length > 1024) throw new Error('Message caption exceeds Telegram bot caption limit.');

  let method: NonNullable<BotRelayMessage['media']>['method'];
  let field: string;
  let filename: string;
  let mimeType: string;
  let limit = MAX_FILE_BYTES;
  let size: number;
  let spoiler = false;
  if (media instanceof Api.MessageMediaPhoto && media.photo instanceof Api.Photo) {
    if (media.ttlSeconds != null) throw new Error('Self-destructing media cannot be relayed.');
    if (media.photo.videoSizes?.length) throw new Error('Animated photos are not supported for relay.');
    const sizes = media.photo.sizes.flatMap((item) => {
      if (item instanceof Api.PhotoSize) return [item.size];
      if (item instanceof Api.PhotoSizeProgressive) return item.sizes;
      if (item instanceof Api.PhotoCachedSize) return [item.bytes.length];
      return [];
    });
    if (!sizes.length) throw new Error('Could not verify photo size.');
    size = Math.max(...sizes);
    method = 'sendPhoto';
    field = 'photo';
    filename = 'photo.jpg';
    mimeType = 'image/jpeg';
    spoiler = Boolean(media.spoiler);
    limit = MAX_PHOTO_BYTES;
  } else if (media instanceof Api.MessageMediaDocument && media.document instanceof Api.Document) {
    if (media.ttlSeconds != null) throw new Error('Self-destructing media cannot be relayed.');
    const doc = media.document;
    size = Number(doc.size.toString());
    const attrs = doc.attributes;
    const video = attrs.find((item): item is Api.DocumentAttributeVideo => item instanceof Api.DocumentAttributeVideo);
    const audio = attrs.find((item): item is Api.DocumentAttributeAudio => item instanceof Api.DocumentAttributeAudio);
    if (attrs.some((item) => item instanceof Api.DocumentAttributeSticker)) {
      method = 'sendSticker'; field = 'sticker';
    } else if (video?.roundMessage || media.round) {
      method = 'sendVideoNote'; field = 'video_note';
    } else if (attrs.some((item) => item instanceof Api.DocumentAttributeAnimated)) {
      method = 'sendAnimation'; field = 'animation';
    } else if (audio?.voice || media.voice) {
      method = 'sendVoice'; field = 'voice';
    } else if (audio) {
      method = 'sendAudio'; field = 'audio';
    } else if (video || media.video) {
      method = 'sendVideo'; field = 'video';
    } else {
      method = 'sendDocument'; field = 'document';
    }
    if (text && (method === 'sendSticker' || method === 'sendVideoNote')) {
      throw new Error('Telegram does not support captions for this media type.');
    }
    const name = attrs.find((item): item is Api.DocumentAttributeFilename => item instanceof Api.DocumentAttributeFilename);
    filename = name?.fileName || 'media';
    mimeType = doc.mimeType || 'application/octet-stream';
    spoiler = Boolean(media.spoiler);
  } else {
    throw new Error(`Unsupported Telegram message media: ${media.className}`);
  }

  if (!Number.isSafeInteger(size) || size <= 0 || size > limit) {
    throw new Error(`Telegram media size is unknown or exceeds the ${limit / (1024 * 1024)} MB limit.`);
  }
  const bytes = await message.downloadMedia({
    progressCallback: (downloaded) => {
      if (downloaded.greater(limit)) throw new Error('Telegram media download exceeded the size limit.');
    },
  });
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > limit) {
    throw new Error('Telegram media download failed or exceeded the size limit.');
  }
  return { text, entities, media: { method, field, filename, mimeType, bytes, spoiler } };
}
