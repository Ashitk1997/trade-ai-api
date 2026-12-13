import { Injectable, Logger, MessageEvent } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, Types } from 'mongoose';
import { Observable } from 'rxjs';
import { BrokerAccount } from '../brokers/broker-account.schema';
import { normalizeUnixSeconds } from '../brokers/metarpc-adapter';
import { MetaRpcConnectionService } from '../brokers/metarpc-connection.service';
import { MetaRpcLiveTicksService } from '../brokers/metarpc-live-ticks.service';
import { TerminalStreamRegistry } from '../brokers/terminal-stream-registry';

export interface LiveTick {
  symbol: string;
  bid: number;
  ask: number;
  mid: number;
  time?: number;
  source: 'stream' | 'poll';
}

@Injectable()
export class MetaRpcTickStreamService {
  private readonly logger = new Logger(MetaRpcTickStreamService.name);

  constructor(
    private readonly connections: MetaRpcConnectionService,
    private readonly liveTicks: MetaRpcLiveTicksService,
    private readonly streams: TerminalStreamRegistry,
    @InjectModel(BrokerAccount.name) private readonly accounts: Model<BrokerAccount>,
  ) {}

  stream(ownerId: string, accountId: string, symbol: string): Observable<MessageEvent> {
    const symbolName = symbol.trim();

    return new Observable<MessageEvent>((subscriber) => {
      let closed = false;
      let pollTimer: NodeJS.Timeout | undefined;
      let release: () => void = () => undefined;
      let releaseTerminal: () => void = () => undefined;
      let lastStreamTickAt = 0;
      let polling = false;
      const POLL_MS = 3_000;
      const STREAM_STALE_MS = 5_000;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (pollTimer) clearInterval(pollTimer);
        release();
        releaseTerminal();
        try {
          subscriber.complete();
        } catch {
          /* subscriber already closed */
        }
      };

      const failStream = (message: string) => {
        if (closed) return;
        this.logger.warn(`Tick stream: ${message}`);
        try {
          subscriber.next({ data: JSON.stringify({ type: 'error', message }) });
          subscriber.complete();
        } catch (err) {
          this.logger.error(err);
        } finally {
          cleanup();
        }
      };

      const emitTick = (tick: { bid: number; ask: number; time?: number }, source: 'stream' | 'poll') => {
        if (closed) return;
        try {
          const normalized =
            tick.time !== undefined ? normalizeUnixSeconds(tick.time) : Math.floor(Date.now() / 1000);
          const time = normalized > 0 ? normalized : Math.floor(Date.now() / 1000);
          subscriber.next({
            data: JSON.stringify({
              symbol: symbolName,
              bid: tick.bid,
              ask: tick.ask,
              mid: (tick.bid + tick.ask) / 2,
              time,
              source,
            } satisfies LiveTick),
          });
        } catch (err) {
          this.logger.warn(`Tick emit failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      };

      void this.resolveTerminal(ownerId, accountId)
        .then(({ terminalId }) => {
          if (closed) return;
          try {
            releaseTerminal = this.streams.track(terminalId, cleanup);
            release = this.liveTicks.subscribe(terminalId, symbolName, (tick) => {
              lastStreamTickAt = Date.now();
              emitTick(tick, 'stream');
            });

            const pollOnce = () => {
              if (polling || (lastStreamTickAt > 0 && Date.now() - lastStreamTickAt < STREAM_STALE_MS)) {
                return;
              }
              polling = true;
              const startedAt = Date.now();
              void this.connections
                .symbolInfoTickFallback('MT5', terminalId, symbolName)
                .then((tick) => {
                  if (closed || lastStreamTickAt >= startedAt) return;
                  emitTick(tick, 'poll');
                })
                .catch((err: unknown) => {
                  const message =
                    err instanceof Error ? err.message : 'Could not read symbol tick from MetaRPC.';
                  const lower = message.toLowerCase();
                  if (!lower.includes('busy') && !lower.includes('rate_limit')) {
                    this.logger.debug(`Tick poll failed for ${symbolName}; retrying.`);
                  }
                })
                .finally(() => { polling = false; });
            };

            pollOnce();
            pollTimer = setInterval(pollOnce, POLL_MS);
            pollTimer.unref?.();

            subscriber.next({ data: JSON.stringify({ type: 'ready', symbol: symbolName, source: 'poll' }) });

          } catch (err) {
            failStream(err instanceof Error ? err.message : 'Tick stream setup failed.');
          }
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : 'Tick stream failed.';
          failStream(message);
        });

      return cleanup;
    });
  }

  async mrpcTickWebSocketUrl(ownerId: string, accountId: string, symbol: string) {
    const symbolName = symbol.trim();
    const { terminalId } = await this.resolveTerminal(ownerId, accountId);
    const url = this.liveTicks.buildOnSymbolTickUrl(terminalId, symbolName);
    if (!url) {
      throw new Error('Live MetaRPC tick stream is not configured on the server.');
    }
    return { url, symbol: symbolName, terminalId };
  }

  private async resolveTerminal(ownerId: string, accountId: string) {
    if (!isValidObjectId(ownerId) || !isValidObjectId(accountId)) {
      throw new Error('Broker account not found.');
    }
    const account = await this.accounts
      .findOne({
        _id: accountId,
        ownerId: new Types.ObjectId(ownerId),
      })
      .exec();
    if (!account) throw new Error('Broker account not found.');
    if (account.platform !== 'MT5' || account.connectionStatus !== 'CONNECTED' || !account.terminalId) {
      throw new Error('Connect the MT5 account before starting the tick stream.');
    }
    return { terminalId: account.terminalId };
  }
}
