import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import { Candle } from '../../interfaces/candle.interface';
import { toMrpcPeriod } from './mrpc-timeframes';

@Injectable()
export class MrpcClient {
  private readonly logger = new Logger(MrpcClient.name);
  private readonly http: AxiosInstance;
  private cachedTerminalId: string | null = null;
  private terminalResolvedAt = 0;

  constructor(private readonly config: ConfigService) {
    const baseURL =
      this.config.get<string>('MRPC_BASE_URL')
      || this.config.get<string>('FUSION_AGENT_MRPC_BASE_URL')
      || 'https://mt5.mrpc.pro';
    this.http = axios.create({
      baseURL,
      timeout: Number(this.config.get('MRPC_REQUEST_TIMEOUT_MS') || this.config.get('FUSION_AGENT_MRPC_TIMEOUT_MS') || 30_000),
    });
  }

  private authHeaders(): Record<string, string> {
    const key = this.config.get<string>('MRPC_API_KEY') || this.config.get<string>('META_RPC_API_KEY');
    if (!key) return {};
    const mode = (this.config.get<string>('MRPC_AUTH_MODE') || 'apikey').toLowerCase();
    if (mode === 'bearer' || mode === 'authorization') {
      const header = this.config.get<string>('MRPC_API_KEY_HEADER') || 'Authorization';
      const prefix = this.config.get<string>('MRPC_API_KEY_PREFIX') ?? 'Bearer';
      return { [header]: prefix ? `${prefix} ${key}` : key };
    }
    return { APIKey: key };
  }

  private async resolveTerminalId(): Promise<string> {
    const fromEnv = this.config.get<string>('MRPC_TERMINAL_ID')?.trim();
    if (fromEnv) return fromEnv;

    if (this.cachedTerminalId && Date.now() - this.terminalResolvedAt < 5 * 60 * 1000) {
      return this.cachedTerminalId;
    }

    const auto = (this.config.get<string>('MRPC_AUTO_TERMINAL') ?? 'true').toLowerCase() !== 'false';
    if (!auto) {
      throw new ServiceUnavailableException(
        'Set MRPC_TERMINAL_ID in .env (Portal → running MT5 terminal id) or enable MRPC_AUTO_TERMINAL=true',
      );
    }

    const key = this.config.get<string>('MRPC_API_KEY') || this.config.get<string>('META_RPC_API_KEY');
    const back = this.config.get<string>('MRPC_BACKOFFICE_URL') || 'https://back.mrpc.pro';
    try {
      const { data } = await axios.get(`${back}/Account/Terminals`, {
        params: { state: 'running' },
        headers: { APIKey: key, Authorization: key ? `Bearer ${key}` : undefined },
        timeout: 20000,
      });
      const terminals: { terminalId?: string; id?: string; platform?: string }[] =
        data?.terminals ?? data?.data?.terminals ?? [];
      const mt5 = terminals.find(t => (t.platform || '').toUpperCase() === 'MT5') ?? terminals[0];
      const tid = mt5?.terminalId ?? mt5?.id;
      if (!tid) {
        throw new ServiceUnavailableException('No running MetaRPC terminal found — start MT5 terminal in Portal');
      }
      this.cachedTerminalId = tid;
      this.terminalResolvedAt = Date.now();
      this.logger.log(`Using MRPC terminal id ${tid.slice(0, 8)}…`);
      return tid;
    } catch (e) {
      const msg = e instanceof ServiceUnavailableException ? e.message : (e as Error).message;
      throw new ServiceUnavailableException(`MRPC terminal resolve failed: ${msg}`);
    }
  }

  private async requestHeaders(): Promise<Record<string, string>> {
    const id = await this.resolveTerminalId();
    return { ...this.authHeaders(), id };
  }

  async getHistoricalCandles(params: {
    symbol: string;
    timeframe: string;
    limit: number;
    from?: string;
    to?: string;
  }): Promise<Candle[]> {
    const path = this.config.get<string>('MRPC_HISTORY_PATH') || '/PriceHistory';
    if (!this.config.get<string>('MRPC_BASE_URL') && !this.config.get<string>('FUSION_AGENT_MRPC_BASE_URL') && !this.config.get<string>('META_RPC_API_KEY')) {
      throw new ServiceUnavailableException('Configure META_RPC_API_KEY (and optional MRPC_BASE_URL) in .env');
    }

    const headers = await this.requestHeaders();
    const period = toMrpcPeriod(params.timeframe);
    const query: Record<string, string | number> = {
      symbol: params.symbol,
      timeframe: period,
      maxBars: params.limit,
    };

    if (params.from) query.fromTime = Math.floor(new Date(params.from).getTime() / 1000);
    if (params.to) query.toTime = Math.floor(new Date(params.to).getTime() / 1000);

    try {
      const method = (this.config.get<string>('MRPC_HISTORY_METHOD') || 'GET').toUpperCase();
      const response =
        method === 'POST'
          ? await this.http.post(path, query, { headers })
          : await this.http.get(path, { params: query, headers });

      if (response.data?.error) {
        const err = response.data.error;
        throw new ServiceUnavailableException(
          err.errorMessage || err.message || JSON.stringify(err),
        );
      }
      return this.normalizeCandles(response.data, params.symbol, params.timeframe);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      const ax = error as { response?: { status?: number; data?: unknown }; message?: string };
      const detail = ax.response?.data ? JSON.stringify(ax.response.data).slice(0, 400) : ax.message;
      this.logger.error(`MRPC history failed: ${detail}`);
      throw new ServiceUnavailableException(
        `MRPC historical data request failed: ${detail ?? ax.message}. Use /PriceHistory + terminal id (see .env.example).`,
      );
    }
  }

  normalizeCandles(payload: any, symbol: string, timeframe: string): Candle[] {
    const rows =
      payload?.data?.bars ??
      payload?.data?.candles ??
      (Array.isArray(payload) ? payload : payload?.data ?? payload?.bars ?? payload?.candles ?? payload?.result);

    if (!Array.isArray(rows)) {
      throw new ServiceUnavailableException(
        'Unrecognized MRPC candle response. Expected data.bars from /PriceHistory.',
      );
    }
    return rows
      .map((row: any) => {
        const timeValue = row.time ?? row.timestamp ?? row.timeUtc ?? row.date;
        const time =
          typeof timeValue === 'number'
            ? new Date(timeValue < 1e12 ? timeValue * 1000 : timeValue)
            : new Date(timeValue);
        const candle: Candle = {
          symbol,
          timeframe,
          time,
          open: Number(row.open ?? row.o),
          high: Number(row.high ?? row.h),
          low: Number(row.low ?? row.l),
          close: Number(row.close ?? row.c),
          volume: Number(row.volume ?? row.tickVolume ?? row.realVolume ?? row.v ?? 0),
          provider: 'mrpc',
          isClosed: true,
        };
        if (!Number.isFinite(time.getTime()) || ![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) {
          return null;
        }
        return candle;
      })
      .filter((c): c is Candle => c != null)
      .sort((a, b) => a.time.getTime() - b.time.getTime());
  }
}