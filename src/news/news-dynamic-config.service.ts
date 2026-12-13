import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { ComponentKey } from './news-impact.types';
import { NewsGlobalSettings } from './schemas/news-global-settings.schema';

export type PublicNewsGlobalConfig = ReturnType<NewsDynamicConfigService['toPublic']>;

@Injectable()
export class NewsDynamicConfigService implements OnModuleInit {
  private cache?: { loadedAt: number; row: NewsGlobalSettings };

  constructor(
    @InjectModel(NewsGlobalSettings.name) private readonly global: Model<NewsGlobalSettings>,
    private readonly env: ConfigService,
  ) {}

  async onModuleInit() {
    await this.ensureGlobal();
  }

  async ensureGlobal(): Promise<NewsGlobalSettings> {
    let row = await this.global.findOne({ key: 'global' }).exec();
    if (!row) {
      try {
        row = await this.global.create({ key: 'global', ...this.envBootstrapPatch() });
      } catch (error) {
        // Another process (PROCESS_ROLES split) created it first: use theirs.
        if ((error as { code?: number })?.code !== 11000) throw error;
        row = await this.global.findOne({ key: 'global' }).exec();
        if (!row) throw error;
      }
    }
    this.cache = { loadedAt: Date.now(), row };
    return row;
  }

  async get(): Promise<PublicNewsGlobalConfig> {
    const row = await this.readRow();
    return this.toPublic(row);
  }

  async update(patch: Record<string, unknown>): Promise<PublicNewsGlobalConfig> {
    const row = await this.global
      .findOneAndUpdate({ key: 'global' }, { $set: patch }, { returnDocument: 'after', upsert: true })
      .exec();
    this.cache = { loadedAt: Date.now(), row: row! };
    return this.toPublic(row!);
  }

  async impactWeights(): Promise<Record<ComponentKey, number>> {
    const row = await this.readRow();
    return normalizeWeights(row.impactWeights);
  }

  async strengthThresholds() {
    const row = await this.readRow();
    return row.strengthThresholds ?? { lowMax: 30, mediumMax: 60, highMax: 80 };
  }

  async syncHorizon() {
    const row = await this.readRow();
    return {
      lookbackDays: row.syncLookbackDays ?? 3,
      lookaheadDays: row.syncLookaheadDays ?? 14,
    };
  }

  async alertTiming() {
    const row = await this.readRow();
    const envSched = this.env.get<string>('NEWS_ALERT_SCHEDULER_MS');
    const schedulerMs = envSched?.trim()
      ? intEnv(envSched, 30_000)
      : (row.alertSchedulerMs ?? 30_000);
    const envLead = this.env.get<string>('NEWS_ALERT_APPROACH_MINUTES');
    const approachMinutes = envLead?.trim()
      ? intEnv(envLead, 10)
      : (row.alertApproachMinutes ?? 10);
    const approachSlackMinutes = numEnv(
      this.env.get('NEWS_ALERT_APPROACH_SLACK_MINUTES'),
      row.alertApproachSlackMinutes ?? Math.max(1.5, schedulerMs / 60_000 + 0.5),
    );
    return {
      approachMinutes,
      approachSlackMinutes,
      releaseLookbackMinutes: row.alertReleaseLookbackMinutes ?? 12,
      schedulerMs,
    };
  }

  async marketConfirmMinMinutes() {
    const row = await this.readRow();
    return row.marketConfirmMinMinutes ?? 5;
  }

  async defaultRiskWindows() {
    const row = await this.readRow();
    return row.defaultRiskWindows ?? {};
  }

  async defaultUserLimits() {
    const row = await this.readRow();
    return {
      maxSpreadPrice: row.defaultMaxSpreadPrice ?? 0.85,
      maxVolatilityRangeRatio: row.defaultMaxVolatilityRangeRatio ?? 2.5,
    };
  }

  async calendarFilters() {
    const row = await this.readRow();
    return {
      countries: row.filterCountries?.length ? row.filterCountries : ['US'],
      currencies: row.filterCurrencies?.length ? row.filterCurrencies : ['USD'],
      importance: row.syncImportanceLevels?.length ? row.syncImportanceLevels : ['HIGH', 'MEDIUM', 'LOW'],
      patterns: row.eventWatchPatterns ?? [],
      blockLowInDefault: row.blockLowImpactInDefaultWindow !== false,
    };
  }

  async fomcConfig() {
    const row = await this.readRow();
    return {
      rssUrl: row.fomcRssUrl || 'https://www.federalreserve.gov/feeds/press_monetary.xml',
      cacheMinutes: row.fomcRssCacheMinutes ?? 15,
      eventWindowHours: row.fomcEventWindowHours ?? 36,
    };
  }

  async backtestDefaultDays() {
    const row = await this.readRow();
    return row.backtestDefaultDays ?? 90;
  }

  async matchesCalendarFilter(event: string, country: string, currency: string): Promise<boolean> {
    const filters = await this.calendarFilters();
    const c = country.trim().toUpperCase();
    const cur = currency.trim().toUpperCase();
    if (!filters.countries.includes(c) && !filters.currencies.includes(cur)) return false;
    if (!filters.patterns.length) return true;
    return filters.patterns.some((p) => {
      try {
        return new RegExp(p, 'i').test(event);
      } catch {
        return false;
      }
    });
  }

  private async readRow(): Promise<NewsGlobalSettings> {
    const ttl = 30_000;
    if (this.cache && Date.now() - this.cache.loadedAt < ttl) return this.cache.row;
    const row = await this.ensureGlobal();
    return row;
  }

  private envBootstrapPatch(): Partial<NewsGlobalSettings> {
    const weightsJson = this.env.get<string>('NEWS_IMPACT_WEIGHTS_JSON');
    let impactWeights: Record<string, number> | undefined;
    if (weightsJson?.trim()) {
      try {
        impactWeights = JSON.parse(weightsJson) as Record<string, number>;
      } catch {
        /* ignore */
      }
    }
    return {
      ...(impactWeights ? { impactWeights } : {}),
      defaultMaxSpreadPrice: numEnv(this.env.get('NEWS_DEFAULT_MAX_SPREAD'), 0.85),
      defaultMaxVolatilityRangeRatio: numEnv(this.env.get('NEWS_DEFAULT_VOL_RATIO'), 2.5),
      syncLookbackDays: intEnv(this.env.get('NEWS_SYNC_LOOKBACK_DAYS'), 3),
      syncLookaheadDays: intEnv(this.env.get('NEWS_SYNC_LOOKAHEAD_DAYS'), 14),
      alertApproachMinutes: intEnv(this.env.get('NEWS_ALERT_APPROACH_MINUTES'), 10),
      alertSchedulerMs: intEnv(this.env.get('NEWS_ALERT_SCHEDULER_MS'), 30_000),
    };
  }

  toPublic(row: NewsGlobalSettings) {
    return {
      impactWeights: normalizeWeights(row.impactWeights),
      strengthThresholds: row.strengthThresholds ?? { lowMax: 30, mediumMax: 60, highMax: 80 },
      syncLookbackDays: row.syncLookbackDays,
      syncLookaheadDays: row.syncLookaheadDays,
      alertApproachMinutes: row.alertApproachMinutes,
      alertReleaseLookbackMinutes: row.alertReleaseLookbackMinutes,
      alertSchedulerMs: row.alertSchedulerMs,
      marketConfirmMinMinutes: row.marketConfirmMinMinutes,
      defaultMaxSpreadPrice: row.defaultMaxSpreadPrice,
      defaultMaxVolatilityRangeRatio: row.defaultMaxVolatilityRangeRatio,
      defaultRiskWindows: row.defaultRiskWindows,
      filterCountries: row.filterCountries,
      filterCurrencies: row.filterCurrencies,
      syncImportanceLevels: row.syncImportanceLevels,
      eventWatchPatterns: row.eventWatchPatterns,
      fomcRssUrl: row.fomcRssUrl,
      fomcRssCacheMinutes: row.fomcRssCacheMinutes,
      blockLowImpactInDefaultWindow: row.blockLowImpactInDefaultWindow,
      backtestDefaultDays: row.backtestDefaultDays,
      fomcEventWindowHours: row.fomcEventWindowHours,
    };
  }
}

function normalizeWeights(raw: Record<string, number> | undefined): Record<ComponentKey, number> {
  const fallback: Record<ComponentKey, number> = {
    importance: 0.25,
    surprise: 0.25,
    historical: 0.15,
    dxy: 0.15,
    yield10y: 0.1,
    xauusd: 0.1,
  };
  if (!raw) return fallback;
  const out = { ...fallback };
  for (const key of Object.keys(fallback) as ComponentKey[]) {
    const v = Number(raw[key]);
    if (Number.isFinite(v) && v >= 0) out[key] = v;
  }
  return out;
}

function numEnv(raw: unknown, fallback: number) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function intEnv(raw: unknown, fallback: number) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}