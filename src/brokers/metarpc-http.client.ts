import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BrokerPlatform } from './broker-account.schema';
import { MetaRpcEnvelope, MetaRpcTerminalNotFoundError, MetaRpcUnknownOutcomeError } from './metarpc.types';
import { TerminalQueueFullError, TerminalRequestGate } from './terminal-request-gate';

/** Calls that change broker state and must never be resent blindly after an unknown outcome. */
const NON_IDEMPOTENT_PATHS = new Set(['/OrderSend', '/OrderClose']);

const META_RPC_BASE_URLS: Record<BrokerPlatform, string> = {
  MT4: 'https://mt4.mrpc.pro',
  MT5: 'https://mt5.mrpc.pro',
};

@Injectable()
export class MetaRpcHttpClient {
  private readonly logger = new Logger(MetaRpcHttpClient.name);

  constructor(
    private readonly config: ConfigService,
    private readonly gate: TerminalRequestGate,
    @Inject('META_RPC_HISTORY_GATE') private readonly historyGate: TerminalRequestGate,
  ) {}

  async get<T>(
    platform: BrokerPlatform,
    path: string,
    terminalId: string | undefined,
    query?: Record<string, string | number | undefined>,
  ): Promise<T> {
    const send = () => this.send<T>(platform, path, terminalId, query, 0, this.requestPolicy(path));
    if (!terminalId) return send();
    const history = path === '/PriceHistory';
    const laneGate = history ? this.historyGate : this.gate;
    const laneId = history ? `${terminalId}::ph` : terminalId;
    try {
      return await laneGate.run(laneId, send);
    } catch (error) {
      if (error instanceof TerminalQueueFullError) {
        throw new ServiceUnavailableException('This terminal is busy. Wait for the current MetaRPC requests to finish.');
      }
      throw error;
    }
  }

  private requestPolicy(path: string): { timeoutMs: number; maxAttempts: number } {
    if (path === '/PriceHistory') {
      return { timeoutMs: 90_000, maxAttempts: 3 };
    }
    if (NON_IDEMPOTENT_PATHS.has(path)) {
      return { timeoutMs: 45_000, maxAttempts: 1 };
    }
    return { timeoutMs: 45_000, maxAttempts: 2 };
  }

  private async send<T>(
    platform: BrokerPlatform,
    path: string,
    terminalId: string | undefined,
    query: Record<string, string | number | undefined> | undefined,
    attempt: number,
    policy = this.requestPolicy(path),
  ): Promise<T> {
    const apiKey = this.config.get<string>('META_RPC_API_KEY');
    if (!apiKey) {
      throw new ServiceUnavailableException('MetaRPC API key is not configured.');
    }

    const url = new URL(path, META_RPC_BASE_URLS[platform]);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          APIKey: apiKey,
          ...(terminalId ? { id: terminalId } : {}),
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(policy.timeoutMs),
        cache: 'no-store',
      });
    } catch {
      if (NON_IDEMPOTENT_PATHS.has(path)) {
        this.logger.warn(`MetaRPC ${path} timed out or failed in transit; outcome unknown, not resent.`);
        throw new MetaRpcUnknownOutcomeError(path);
      }
      if (attempt + 1 < policy.maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 400 + attempt * 600));
        return this.send(platform, path, terminalId, query, attempt + 1, policy);
      }
      throw new ServiceUnavailableException(
        path === '/PriceHistory'
          ? 'MetaRPC price history timed out. Keep MT5 logged in with the bridge EA on a chart; wait if history is still loading, then retry.'
          : 'MetaRPC request failed or timed out.',
      );
    }

    let result: MetaRpcEnvelope<T>;
    let bodyPreview = '';
    try {
      result = await this.readEnvelope<T>(response);
    } catch (error) {
      bodyPreview = error instanceof Error ? error.message : '';
      if (NON_IDEMPOTENT_PATHS.has(path)) {
        this.logger.warn(`MetaRPC ${path} HTTP ${response.status} unreadable body; outcome unknown, not resent.`);
        throw new MetaRpcUnknownOutcomeError(path);
      }
      if (attempt < 1) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return this.send(platform, path, terminalId, query, attempt + 1, policy);
      }
      this.logger.warn(
        `MetaRPC ${path} HTTP ${response.status} non-json ${this.redactErrorMessage(bodyPreview, [apiKey, terminalId ?? ''])}`,
      );
      throw new BadGatewayException('MetaRPC returned an unreadable response.');
    }

    if (!response.ok || result.error || result.data === undefined) {
      const errorCode = result.error?.errorCode ?? `HTTP_${response.status}`;
      const propertyHint = (result.error?.properties ?? [])
        .map((entry) => {
          const key = entry.errorArgKey?.trim();
          const value = entry.errorArgValue?.trim();
          if (!key || !value) return '';
          return `${key}: ${value}`;
        })
        .filter(Boolean)
        .join('; ');
      const baseMessage = result.error?.errorMessage ?? result.message;
      const combinedMessage = [baseMessage, propertyHint].filter(Boolean).join(' — ');
      const details = this.redactErrorMessage(
        combinedMessage,
        [apiKey, terminalId ?? '', ...Object.values(query ?? {}).map(String)],
      );
      const staleTerminalCodes = new Set([
        'TERMINAL_NOT_FOUND',
        'TERMINAL_INSTANCE_NOT_FOUND',
      ]);
      if (staleTerminalCodes.has(errorCode.toUpperCase())) {
        throw new MetaRpcTerminalNotFoundError();
      }
      const normalizedCode = errorCode.toUpperCase();
      let message = details
        ? `MetaRPC rejected the request (${errorCode}): ${details}`
        : `MetaRPC rejected the request (${errorCode}).`;
      if (normalizedCode === 'BROKER_SERVER_NOT_FOUND') {
        message =
          'Broker server name not found in MetaAPI (search.mtapi.io). '
          + 'Use the exact MT5 server name (File → Login to Trade Account), or Brokers → search by company name. '
          + 'If the name is still missing, switch connection type to Host and port using an address from the broker list.';
      } else if (
        normalizedCode === 'CONNECT_EX_INVALID_LOGIN_ERROR'
        || /invalid login|Invalid account/i.test(details)
      ) {
        message =
          'MetaRPC could not log in to the broker (invalid login). '
          + 'Use the exact MT5 server/cluster name from File → Login to Trade Account (demo vs live must match the account). '
          + 'Use the main trading password, not the investor (read-only) password. '
          + 'Check account number and update credentials under Broker accounts → Edit, then Connect again.';
      } else if (normalizedCode === 'TERMINAL_SCRIPT_NOT_POLLING') {
        message =
          'MetaRPC lost contact with the MT5 chart script (no heartbeat). '
          + 'Open the connected MT5 terminal, keep it logged in, and ensure the MetaRPC bridge EA is running on a chart. '
          + 'Disconnect and reconnect the broker account in TradeAI, then wait ~30s before backtest or auto-trade. '
          + 'If a large history download was in progress, retry after the terminal is idle.';
      } else if (normalizedCode === 'TERMINAL_API_NOT_RESPONDING') {
        message =
          'MetaRPC cannot reach your MT5 terminal API (Unreachable / no heartbeat). '
          + 'Keep MT5 open and logged in, confirm the bridge EA is running on a chart with Algo Trading enabled, '
          + 'then TradeAI → Broker accounts → Disconnect → Connect and wait ~60s. '
          + 'Avoid reconnecting repeatedly while history is still downloading.';
      } else if (
        normalizedCode === 'COMMAND_TIMEOUT_EXCEEDED'
        || (normalizedCode === 'MQL5_SIDE_ERROR' && /timeout|cancelled|canceled/i.test(details))
      ) {
        message =
          'MetaRPC timed out talking to MT5 (terminal busy or bridge paused). '
          + 'Let history downloads finish, keep the bridge EA on a chart, then retry after ~30s.';
      } else if (
        normalizedCode === 'MQL5_SIDE_ERROR'
        && /HistoryNotReady|still downloading|ErrMarketUnknownSymbol/i.test(details)
      ) {
        message =
          'MT5 is still downloading history for this symbol (or the symbol name is wrong). '
          + 'In MT5: open Market Watch → add the symbol → wait until the download spinner stops (1–3 min). '
          + 'Use the exact broker name (e.g. US30 vs USTEC, XAUUSD vs XAUUSDm). Then retry scan.';
      } else if (
        normalizedCode === 'MQL5_SIDE_ERROR'
        && /4304|ErrMarketLasttimeUnknown|no ticks/i.test(details)
      ) {
        message =
          'MT5 has no live tick for this symbol (error 4304). Add the symbol to Market Watch in MT5, '
          + 'use the exact broker symbol (e.g. XAUUSD vs XAUUSDm), ensure the market is open, and wait if the terminal is still loading history.';
      } else if (normalizedCode === 'TERMINAL_RATE_LIMIT_EXCEEDED' && terminalId) {
        const retryMatch = /retry after (\d+)/i.exec(details);
        const retrySec = retryMatch ? Math.max(1, Number(retryMatch[1]) || 1) : 5;
        this.gate.pauseUntil(terminalId, Date.now() + retrySec * 1000 + 2_000);
      }
      throw new BadGatewayException(message);
    }
    return result.data;
  }

  private async readEnvelope<T>(response: Response): Promise<MetaRpcEnvelope<T>> {
    const raw = typeof response.text === 'function'
      ? await response.text()
      : JSON.stringify(await response.json());
    const trimmed = raw.replace(/^\uFEFF/, '').trim();
    if (!trimmed) throw new Error('empty body');
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(trimmed.slice(0, 160));
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(trimmed.slice(0, 160));
    }
    return parsed as MetaRpcEnvelope<T>;
  }

  private redactErrorMessage(message: string | undefined, secrets: string[]): string {
    if (!message) return '';
    let safeMessage = message;
    for (const secret of secrets) {
      if (secret) safeMessage = safeMessage.split(secret).join('[redacted]');
    }
    return safeMessage.replace(/[\r\n\t]+/g, ' ').slice(0, 180).trim();
  }
}