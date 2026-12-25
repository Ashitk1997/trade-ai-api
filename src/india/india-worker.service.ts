import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Lease, LeaseLockService } from '../modules/platform/lease-lock.service';
import { AlertEngineService } from './alerts/alert-engine.service';
import { AlertReportService } from './alerts/alert-report.service';
import { BacktestDispatcher } from './backtest/backtest-dispatcher.service';
import { indiaEncryptionKey } from './common/encryption';
import { INDIA_ENGINE_LEASE } from './common/engine-lease';
import { EngineService } from './engine/engine.service';
import { FusionService } from './fusion/fusion.service';
import { StockEngineService } from './stocks/stock-engine.service';

const TICK_MS = 1_000;
const LEASE_MS = 15_000;
const RENEW_MS = 5_000;

/** Runs the engine once a second while this process holds the lease, so two workers never both trade. */
@Injectable()
export class IndiaWorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(IndiaWorkerService.name);
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private lease: Lease | null = null;
  private checkedAt = 0;

  constructor(
    private readonly engine: EngineService,
    private readonly backtests: BacktestDispatcher,
    private readonly alerts: AlertEngineService,
    private readonly reports: AlertReportService,
    private readonly fusion: FusionService,
    private readonly stocks: StockEngineService,
    private readonly leases: LeaseLockService,
    private readonly config: ConfigService,
  ) {}

  async onApplicationBootstrap() {
    indiaEncryptionKey(this.config); // stop here when it is missing, not on the first trade
    await this.engine.prepare();
    await this.alerts.prepare();
    await this.stocks.prepare();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  async onApplicationShutdown() {
    clearInterval(this.timer);
    if (this.lease) await this.leases.release(this.lease).catch(() => undefined);
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (await this.holdLease()) {
        await this.engine.tick();
        // Alerts never wait for, or hold up, the paper trades.
        void this.alerts.tick().catch((error) => this.logger.warn(`Alerts: ${String(error)}`));
        void this.reports.tick().catch((error) => this.logger.warn(`Daily reports: ${String(error)}`));
        void this.fusion.tick().catch((error) => this.logger.warn(`India Fusion: ${String(error)}`));
        void this.stocks.tick().catch((error) => this.logger.warn(`Nifty 500 watch: ${String(error)}`));
        void this.backtests.tick().catch((error) => this.logger.warn(`Backtests: ${String(error)}`));
      }
    } catch (error) {
      this.logger.error(`Tick failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.ticking = false;
    }
  }

  private async holdLease(): Promise<boolean> {
    const now = Date.now();
    if (now - this.checkedAt < RENEW_MS) return this.lease !== null;
    const held = this.lease;
    this.lease = null; // a failed check must not leave this process trading
    if (held && (await this.leases.renew(held, LEASE_MS))) this.lease = held;
    else this.lease = await this.leases.tryAcquire(INDIA_ENGINE_LEASE, LEASE_MS);
    this.checkedAt = now;
    if (Boolean(held) !== Boolean(this.lease)) {
      this.logger.log(this.lease ? 'Trading: this worker holds the engine lease.' : 'Standing by: another worker is trading.');
    }
    return this.lease !== null;
  }
}
