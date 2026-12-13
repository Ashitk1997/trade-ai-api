import { processHasRole } from '../modules/platform/process-roles';
import { forwardRef, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { NewMessage, type NewMessageEvent } from 'telegram/events';
import { DeletedMessage, DeletedMessageEvent } from 'telegram/events/DeletedMessage';
import { EditedMessage, EditedMessageEvent } from 'telegram/events/EditedMessage';
import { TelegramClient } from 'telegram';
import { utils } from 'telegram';
import { TelegramMonitoredGroup } from './schemas/telegram-monitored-group.schema';
import { TelegramUserLink } from './schemas/telegram-user-link.schema';
import { TelegramMtprotoClientService } from './telegram-mtproto-client.service';
import { TelegramGroupSignalExecutionService } from './telegram-group-signal-execution.service';
import { TelegramGroupSignalIngestService } from './telegram-group-signal-ingest.service';
import { TelegramGroupMessageForwardService } from './telegram-group-message-forward.service';
import { telegramChatIdAliases } from './telegram-chat-id.util';
import { telegramMessageText } from './telegram-message-text.util';
import { TelegramSignalEditService } from './telegram-signal-edit.service';
import { parseEnvBool } from '../config/parse-env-bool';
import { Lease, LeaseLockService } from '../modules/platform/lease-lock.service';
import { listenerOwnerCap } from './telegram-listener-ownership.util';

const LISTENER_LEASE_TTL_MS = 150_000;

type ArmedHandlers = {
  client: TelegramClient;
  handlers: Array<{ callback: (event: never) => void; event: NewMessage | DeletedMessage | EditedMessage }>;
};

@Injectable()
export class TelegramGroupListenerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramGroupListenerService.name);
  private listenerHealthTimer?: NodeJS.Timeout;
  private readonly handlerInstalled = new Set<string>();
  /** Client instance handlers were attached to — must re-arm after MTProto reconnect. */
  private readonly handlerClient = new Map<string, TelegramClient>();
  private readonly armed = new Map<string, ArmedHandlers>();
  private readonly leases = new Map<string, Lease>();
  private lastCapWarningAt = 0;
  private readonly enabledCache = new Map<
    string,
    { expires: number; rows: Map<string, { title: string; chatId: string }> }
  >();

  constructor(
    @Inject(forwardRef(() => TelegramMtprotoClientService))
    private readonly mtproto: TelegramMtprotoClientService,
    private readonly ingest: TelegramGroupSignalIngestService,
    private readonly forward: TelegramGroupMessageForwardService,
    private readonly execution: TelegramGroupSignalExecutionService,
    @InjectModel(TelegramMonitoredGroup.name)
    private readonly groups: Model<TelegramMonitoredGroup>,
    @InjectModel(TelegramUserLink.name)
    private readonly links: Model<TelegramUserLink>,
    private readonly edits: TelegramSignalEditService,
    @Optional() private readonly locks?: LeaseLockService,
  ) {}

  /** TELEGRAM_LISTENER_LEASES=true: one process per customer session, enforced by a MongoDB lease. */
  private leasesEnabled(): boolean {
    return Boolean(this.locks) && parseEnvBool(process.env.TELEGRAM_LISTENER_LEASES, false);
  }

  async onModuleInit(): Promise<void> {
    // PROCESS_ROLES split: only the process carrying this role runs the loop (unset = all roles).
    if (!processHasRole('telegram')) return;
    void this.bootstrapListeners();
    /** Re-arm after GramJS autoReconnect / connectFresh swaps the client instance. */
    this.listenerHealthTimer = setInterval(() => void this.bootstrapListeners(), 45_000);
    this.listenerHealthTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.listenerHealthTimer) clearInterval(this.listenerHealthTimer);
    for (const lease of this.leases.values()) void this.locks?.release(lease).catch(() => undefined);
  }

  async refreshOwner(ownerId: string): Promise<void> {
    // Called from API routes (link/group changes). A process without the telegram role must not arm
    // a second live listener for the same session.
    if (!processHasRole('telegram')) return;
    this.enabledCache.delete(ownerId);
    if (!(await this.holdsOwnerLease(ownerId))) return;
    await this.ensureHandler(ownerId);
  }

  async bootstrapListeners(): Promise<void> {
    const cap = listenerOwnerCap(process.env.TELEGRAM_LISTENER_MAX_OWNERS);
    const filter = { status: 'connected' as const };
    // Deterministic order so the same customers stay armed from one pass to the next.
    const linked = await this.links.find(filter).sort({ _id: 1 }).limit(cap).exec();
    if (linked.length >= cap && Date.now() - this.lastCapWarningAt > 3_600_000) {
      const total = await this.links.countDocuments(filter).exec();
      if (total > cap) {
        this.lastCapWarningAt = Date.now();
        this.logger.warn(
          `Telegram listeners are capped at ${cap} customers; ${total - cap} connected customer(s) are NOT being listened to. `
          + 'Raise TELEGRAM_LISTENER_MAX_OWNERS if this server can hold more Telegram connections.',
        );
      }
    }
    for (const row of linked) {
      try {
        const ownerId = String(row.ownerId);
        if (!(await this.holdsOwnerLease(ownerId))) {
          this.disarm(ownerId);
          continue;
        }
        await this.ensureHandler(ownerId);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Listener bootstrap skipped for ${row.ownerId}: ${msg}`);
      }
    }
  }

  /** True when leases are off, or this process holds (or just took) the customer's listener lease. */
  private async holdsOwnerLease(ownerId: string): Promise<boolean> {
    if (!this.leasesEnabled() || !this.locks) return true;
    try {
      const held = this.leases.get(ownerId);
      if (held && (await this.locks.renew(held, LISTENER_LEASE_TTL_MS))) return true;
      this.leases.delete(ownerId);
      const lease = await this.locks.tryAcquire(`telegram-listener:${ownerId}`, LISTENER_LEASE_TTL_MS);
      if (!lease) return false;
      this.leases.set(ownerId, lease);
      if (held) this.logger.warn(`Telegram listener lease for ${ownerId} was re-acquired after a lapse.`);
      return true;
    } catch (error) {
      // Cannot tell who owns the session: stay passive rather than risk two listeners.
      this.logger.warn(`Listener lease check failed for ${ownerId}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Remove this process's live handlers for a customer (another process owns the session now). */
  private disarm(ownerId: string): void {
    const armed = this.armed.get(ownerId);
    if (armed) {
      for (const { callback, event } of armed.handlers) {
        try {
          armed.client.removeEventHandler(callback, event);
        } catch {
          /* client already gone */
        }
      }
      this.logger.warn(`Telegram live listener disarmed for owner ${ownerId} (session owned by another process).`);
    }
    this.armed.delete(ownerId);
    this.handlerInstalled.delete(ownerId);
    this.handlerClient.delete(ownerId);
  }

  private async ensureHandler(ownerId: string): Promise<void> {
    const client = await this.mtproto.getClient(ownerId);
    const bound = this.handlerClient.get(ownerId);
    if (this.handlerInstalled.has(ownerId) && bound === client && client.connected) {
      return;
    }
    if (bound !== client) {
      this.handlerInstalled.delete(ownerId);
      this.handlerClient.delete(ownerId);
    }
    const handlers: ArmedHandlers['handlers'] = [
      { callback: (event: NewMessageEvent) => void this.onMessage(ownerId, event), event: new NewMessage({}) },
      { callback: (event: DeletedMessageEvent) => void this.onDeleted(ownerId, event), event: new DeletedMessage({}) },
    ] as ArmedHandlers['handlers'];
    if (this.edits.enabled()) {
      handlers.push({
        callback: ((event: EditedMessageEvent) => void this.onEdited(ownerId, event)) as (event: never) => void,
        event: new EditedMessage({}),
      });
    }
    for (const { callback, event } of handlers) client.addEventHandler(callback, event);
    this.armed.set(ownerId, { client, handlers });
    this.handlerInstalled.add(ownerId);
    this.handlerClient.set(ownerId, client);
    this.logger.log(`Telegram live listener armed for owner ${ownerId}`);
  }

  private async enabledTitles(
    ownerId: string,
  ): Promise<Map<string, { title: string; chatId: string }>> {
    const cached = this.enabledCache.get(ownerId);
    if (cached && cached.expires > Date.now()) return cached.rows;

    const rows = await this.groups
      .find({ ownerId: new Types.ObjectId(ownerId), enabled: true })
      .exec();
    const map = new Map<string, { title: string; chatId: string }>();
    for (const row of rows) {
      for (const key of telegramChatIdAliases(row.chatId)) {
        map.set(key, { title: row.title, chatId: String(row.chatId) });
      }
    }
    this.enabledCache.set(ownerId, { expires: Date.now() + 30_000, rows: map });
    return map;
  }

  private resolveChatId(event: { chatId?: unknown; peer?: unknown }): string {
    if (event.chatId !== undefined && event.chatId !== null) {
      return String(event.chatId);
    }
    if (event.peer) {
      try {
        return String(utils.getPeerId(event.peer as never, true));
      } catch {
        return '';
      }
    }
    return '';
  }

  private async onDeleted(ownerId: string, event: DeletedMessageEvent): Promise<void> {
    const chatId = this.resolveChatId(event);
    if (!chatId) return;
    const enabled = await this.enabledTitles(ownerId);
    const groupName = telegramChatIdAliases(chatId).map((key) => enabled.get(key)?.title).find(Boolean);
    if (!groupName) return;

    for (const messageId of event.deletedIds) {
      try {
        await this.execution.onSignalMessageDeleted(ownerId, chatId, messageId);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Delete handler failed (${chatId}/${messageId}): ${msg}`);
      }
    }
  }

  /** Edits are recorded with full history and the owner is notified; they never trade. */
  private async onEdited(ownerId: string, event: EditedMessageEvent): Promise<void> {
    const message = event.message;
    if (!message?.id) return;
    const chatId = this.resolveChatId(event);
    if (!chatId) return;
    const enabled = await this.enabledTitles(ownerId);
    const hit = telegramChatIdAliases(chatId).map((key) => enabled.get(key)).find(Boolean);
    if (!hit) return;
    const text = telegramMessageText(message);
    if (!text) return;
    const now = Math.floor(Date.now() / 1000);
    try {
      await this.edits.recordEdit({
        ownerId,
        groupId: hit.chatId,
        groupName: hit.title,
        messageId: message.id,
        senderId: message.senderId ? String(message.senderId) : 'unknown',
        messageTimestamp: typeof message.date === 'number' ? message.date : now,
        editDate: typeof message.editDate === 'number' ? message.editDate : now,
        text,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Edit handler failed (${chatId}/${message.id}): ${msg}`);
    }
  }

  private async onMessage(ownerId: string, event: NewMessageEvent): Promise<void> {
    const message = event.message;
    if (!message?.id) return;

    const chatId = this.resolveChatId(event);
    if (!chatId) return;
    const enabled = await this.enabledTitles(ownerId);
    let groupName: string | undefined;
    let storedChatId = chatId;
    for (const key of telegramChatIdAliases(chatId)) {
      const hit = enabled.get(key);
      if (hit) {
        groupName = hit.title;
        storedChatId = hit.chatId;
        break;
      }
    }
    if (!groupName) return;

    void this.forward.maybeForwardLive(ownerId, storedChatId, message).catch((error) => {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Live message forward failed (${chatId}/${message.id}): ${msg}`);
    });

    const text = telegramMessageText(message);
    if (!text) return;

    const senderId = message.senderId ? String(message.senderId) : 'unknown';
    const ts = typeof message.date === 'number'
      ? message.date
      : Math.floor(Date.now() / 1000);

    try {
      await this.ingest.ingest({
        ownerId,
        groupId: storedChatId,
        groupName,
        messageId: message.id,
        senderId,
        messageTimestamp: ts,
        text,
        ingestKind: 'live',
        replyToMessageId: message.replyToMsgId,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Live ingest failed (${chatId}/${message.id}): ${msg}`);
    }
  }
}