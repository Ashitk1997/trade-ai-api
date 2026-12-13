import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { PositionOwnerSnapshotService } from './position-owner-snapshot.service';
import { PositionSyncService } from './position-sync.service';
import { corsOriginAllowed } from '../config/cors-origin.util';

type SocketUser = { id: string; email: string; role: string };

@WebSocketGateway({
  namespace: '/positions',
  cors: {
    origin: (origin, callback) => {
      callback(null, corsOriginAllowed(origin));
    },
    credentials: true,
  },
})
@Injectable()
export class PositionGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(PositionGateway.name);

  @WebSocketServer()
  server!: Server;

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly ownerSnapshots: PositionOwnerSnapshotService,
    @Inject(forwardRef(() => PositionSyncService))
    private readonly positionSync: PositionSyncService,
  ) {}

  handleConnection(client: Socket) {
    const user = this.authenticate(client);
    if (!user) {
      client.emit('positions:error', { message: 'Authentication is required.' });
      client.disconnect(true);
      return;
    }
    client.data.user = user;
    void client.join(this.ownerRoom(user.id));
    client.emit('positions:ready', { ownerId: user.id });
    void this.positionSync.ensureMonitorsForOwner(user.id);
    void this.positionSync.syncForOwner(user.id, undefined, 'ws-connected').catch(() => undefined);
    void this.pushHydrate(client, user.id);
  }

  handleDisconnect(client: Socket) {
    client.rooms.clear();
  }

  @SubscribeMessage('positions:hydrate')
  async onHydrateRequest(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { accountId?: string },
  ) {
    const user = client.data.user as SocketUser | undefined;
    if (!user) return { ok: false, message: 'Authentication is required.' };
    const accountId = body?.accountId?.trim();
    if (accountId) {
      try {
        await this.ownerSnapshots.ensureAccountOwner(user.id, accountId);
      } catch {
        return { ok: false, message: 'Broker account not found.' };
      }
    }
    await this.pushHydrate(client, user.id, accountId || undefined);
    return { ok: true };
  }

  @SubscribeMessage('positions:request-sync')
  async onRequestSync(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { accountId?: string },
  ) {
    const user = client.data.user as SocketUser | undefined;
    if (!user) return { ok: false, message: 'Authentication is required.' };
    const accountId = body?.accountId?.trim();
    try {
      if (accountId) {
        await this.ownerSnapshots.ensureAccountOwner(user.id, accountId);
        await this.positionSync.syncForOwner(user.id, accountId, 'manual-ws');
      } else {
        await this.positionSync.syncForOwner(user.id, undefined, 'manual-ws-all');
        await this.pushHydrate(client, user.id);
      }
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Sync failed.';
      return { ok: false, message };
    }
  }

  @SubscribeMessage('positions:subscribe-account')
  async onSubscribeAccount(@ConnectedSocket() client: Socket, @MessageBody() body: { accountId?: string }) {
    const user = client.data.user as SocketUser | undefined;
    const accountId = body?.accountId?.trim();
    if (!user || !accountId) return { ok: false };
    try {
      await this.ownerSnapshots.ensureAccountOwner(user.id, accountId);
    } catch {
      return { ok: false, message: 'Broker account not found.' };
    }
    await client.join(this.accountRoom(accountId));
    await this.pushHydrate(client, user.id, accountId);
    return { ok: true, accountId };
  }

  @SubscribeMessage('positions:unsubscribe-account')
  onUnsubscribeAccount(@ConnectedSocket() client: Socket, @MessageBody() body: { accountId?: string }) {
    const accountId = body?.accountId?.trim();
    if (!accountId) return { ok: false };
    void client.leave(this.accountRoom(accountId));
    return { ok: true, accountId };
  }

  emitToOwner(ownerId: string, event: string, payload: unknown) {
    if (!this.server) return;
    this.server.to(this.ownerRoom(ownerId)).emit(event, payload);
    const accountId = typeof payload === 'object' && payload && 'accountId' in payload
      ? String((payload as { accountId: string }).accountId)
      : undefined;
    if (accountId) {
      this.server.to(this.accountRoom(accountId)).emit(event, payload);
    }
  }

  private async pushHydrate(client: Socket, ownerId: string, accountId?: string) {
    try {
      const data = await this.ownerSnapshots.getOwnerSnapshot(ownerId, accountId);
      client.emit('positions:hydrate', {
        accountId: accountId ?? null,
        positions: data.positions,
        pendingOrders: data.pendingOrders,
        summary: data.summary,
      });
      for (const pos of data.positions) {
        if (pos.profit === undefined || !Number.isFinite(pos.profit) || !pos.ticket) continue;
        client.emit('positions:profit', {
          accountId: pos.accountId,
          ticket: pos.ticket,
          profit: pos.profit,
          source: 'hydrate',
          ...(pos.priceCurrent !== undefined ? { priceCurrent: pos.priceCurrent } : {}),
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load positions.';
      this.logger.warn(`Hydrate failed for owner ${ownerId}: ${message}`);
      client.emit('positions:error', { message });
    }
  }

  private authenticate(client: Socket): SocketUser | undefined {
    const token = this.readToken(client);
    if (!token) return undefined;
    try {
      const payload = this.jwt.verify<{ sub: string; email: string; role: string }>(token, {
        secret: this.config.getOrThrow<string>('JWT_SECRET'),
      });
      return { id: payload.sub, email: payload.email, role: payload.role };
    } catch {
      return undefined;
    }
  }

  private readToken(client: Socket): string | undefined {
    const auth = client.handshake.auth as { token?: string };
    if (auth?.token?.trim()) return auth.token.trim();
    const header = client.handshake.headers.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) return header.slice('Bearer '.length);
    const query = client.handshake.query.token;
    if (typeof query === 'string' && query.trim()) return query.trim();
    return undefined;
  }

  private ownerRoom(ownerId: string) {
    return `owner:${ownerId}`;
  }

  private accountRoom(accountId: string) {
    return `account:${accountId}`;
  }
}