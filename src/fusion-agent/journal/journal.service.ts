import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import * as XLSX from 'xlsx';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { TradeJournalEntry } from './schemas/trade-journal.schema';
import { CallAnalysis } from './schemas/call-analysis.schema';
import { LearnedStrategy } from './schemas/learned-strategy.schema';
import { MarketDataService } from '../market-data/market-data.service';
import { LlmService } from '../llm/llm.service';
import { STRATEGY_NAMES } from '../strategies/strategies.service';
import { parseCallAt } from './parse-call-at';
import { isBadStoredStudy, composeDetailedReasonMr, ruleBasedStudy } from './study-analysis.util';
import { buildLevelOutcome } from './journal-outcome.util';

export interface JournalRowDto {
  callAt: string;
  symbol: string;
  side: string;
  entry: number;
  sl: number;
  tp1?: number;
  tp2?: number;
  tp3?: number;
  timeframe?: string;
  notes?: string;
  outcome?: string;
}

@Injectable()
export class JournalService implements OnModuleInit {
  private readonly logger = new Logger(JournalService.name);

  constructor(
    @InjectModel(TradeJournalEntry.name) private readonly journal: Model<TradeJournalEntry>,
    @InjectModel(CallAnalysis.name) private readonly analysis: Model<CallAnalysis>,
    @InjectModel(LearnedStrategy.name) private readonly strategies: Model<LearnedStrategy>,
    private readonly market: MarketDataService,
    private readonly llm: LlmService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const removed = await this.cleanupDuplicates();
      if (removed > 0) this.logger.log(`Journal: removed ${removed} duplicate call(s)`);
    } catch (e) {
      this.logger.warn(`Journal duplicate cleanup: ${(e as Error).message}`);
    }
    try {
      const purged = await this.purgeBadStudies();
      if (purged > 0) this.logger.log(`Journal: purged ${purged} invalid study cache(s)`);
    } catch (e) {
      this.logger.warn(`Journal bad study purge: ${(e as Error).message}`);
    }
  }

  async purgeBadStudies(): Promise<number> {
    const all = await this.analysis.find().lean();
    let removed = 0;
    for (const a of all) {
      if (isBadStoredStudy(a)) {
        await this.analysis.deleteOne({ _id: a._id });
        removed++;
      }
    }
    await this.strategies.deleteMany({ name: { $regex: /^undetermined$/i } });
    return removed;
  }

  importKeyFromFields(input: {
    symbol: string;
    side: string;
    entry: number;
    sl: number;
    callAt: Date | string;
  }): string {
    const callAt = new Date(input.callAt).getTime();
    return `${input.symbol.toUpperCase()}|${input.side.toUpperCase()}|${callAt}|${input.entry}|${input.sl}`;
  }

  async list(ownerId: string, limit = 500) {
    const entries = await this.journal.find({ ownerId }).sort({ callAt: -1 }).limit(limit).lean();
    if (!entries.length) return entries;
    const ids = entries.map(e => e._id);
    const studied = await this.analysis.find({ journalId: { $in: ids } }).select('journalId').lean();
    const studiedSet = new Set(studied.map(s => String(s.journalId)));
    return entries.map(e => ({
      ...e,
      hasStudy: studiedSet.has(String(e._id)),
    }));
  }

  /** Keep newest row per symbol+callAt+side+entry+sl; set importKey; drop orphan analyses. */
  async cleanupDuplicates(): Promise<number> {
    const groups = await this.journal.aggregate<{
      _id: { symbol: string; callAt: Date; side: string; entry: number; sl: number };
      docs: { id: unknown; createdAt: Date }[];
    }>([
      {
        $group: {
          _id: { symbol: '$symbol', callAt: '$callAt', side: '$side', entry: '$entry', sl: '$sl' },
          docs: { $push: { id: '$_id', createdAt: '$createdAt' } },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ]);

    const idsToDelete: Types.ObjectId[] = [];
    for (const g of groups) {
      const sorted = [...g.docs].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
      for (let i = 1; i < sorted.length; i++) {
        idsToDelete.push(new Types.ObjectId(String(sorted[i].id)));
      }
    }

    if (idsToDelete.length) {
      await this.analysis.deleteMany({ journalId: { $in: idsToDelete } });
      await this.journal.deleteMany({ _id: { $in: idsToDelete } });
    }

    const all = await this.journal.find().lean();
    for (const doc of all) {
      const importKey = this.importKeyFromFields(doc);
      if (doc.importKey !== importKey) {
        await this.journal.updateOne({ _id: doc._id }, { $set: { importKey } });
      }
    }

    const byKey = await this.journal.aggregate<{ _id: string; docs: { id: unknown; createdAt: Date }[] }>([
      { $group: { _id: '$importKey', docs: { $push: { id: '$_id', createdAt: '$createdAt' } }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ]);
    let extra = 0;
    for (const g of byKey) {
      const sorted = [...g.docs].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
      const del = sorted.slice(1).map(d => new Types.ObjectId(String(d.id)));
      if (del.length) {
        await this.analysis.deleteMany({ journalId: { $in: del } });
        await this.journal.deleteMany({ _id: { $in: del } });
        extra += del.length;
      }
    }

    return idsToDelete.length + extra;
  }

  async importRows(ownerId: string, rows: JournalRowDto[]) {
    let inserted = 0;
    let skipped = 0;
    const saved: TradeJournalEntry[] = [];

    for (const r of rows) {
      const callAt = parseCallAt(r.callAt);
      if (!Number.isFinite(callAt.getTime())) {
        skipped++;
        this.logger.warn(`Skip row — invalid callAt: ${r.callAt}`);
        continue;
      }
      const symbol = r.symbol.toUpperCase();
      const side = r.side.toUpperCase();
      const importKey = this.importKeyFromFields({ symbol, side, entry: r.entry, sl: r.sl, callAt });
      const doc = {
        ownerId,
        importKey,
        callAt,
        symbol,
        side,
        entry: r.entry,
        sl: r.sl,
        tp1: r.tp1,
        tp2: r.tp2,
        tp3: r.tp3,
        timeframe: r.timeframe || '5m',
        notes: r.notes,
        outcome: r.outcome,
      };
      const res = await this.journal.updateOne({ importKey }, { $setOnInsert: doc }, { upsert: true });
      if (res.upsertedCount) {
        inserted++;
        const row = await this.journal.findOne({ importKey });
        if (row) saved.push(row);
      } else skipped++;
    }

    return { inserted, skipped, entries: saved };
  }

  parseCsv(text: string): JournalRowDto[] {
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = lines[0].split(',').map(h => h.trim());
    return lines.slice(1).map(line => {
      const cols = line.split(',').map(c => c.trim());
      const record: Record<string, unknown> = {};
      headers.forEach((h, i) => { record[h] = cols[i]; });
      return this.parseRecord(record);
    }).filter((r): r is JournalRowDto => r != null);
  }

  parseExcel(buffer: Buffer): JournalRowDto[] {
    if (!buffer?.length) {
      throw new BadRequestException('Empty file');
    }
    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    } catch {
      throw new BadRequestException('Invalid Excel file');
    }
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) return [];
    const sheet = workbook.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
    return rows.map(r => this.parseRecord(r)).filter((r): r is JournalRowDto => r != null);
  }

  private parseRecord(record: Record<string, unknown>): JournalRowDto | null {
    const get = (...aliases: string[]): unknown => {
      for (const key of Object.keys(record)) {
        const norm = key.trim().toLowerCase();
        if (aliases.includes(norm)) return record[key];
      }
      return undefined;
    };
    const str = (v: unknown): string => {
      if (v instanceof Date) return v.toISOString();
      if (v == null || v === '') return '';
      return String(v).trim();
    };
    const num = (v: unknown): number | undefined => {
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };

    const callAt = str(get('callat', 'datetime', 'date', 'time', 'call time', 'call_time'));
    const symbol = str(get('symbol', 'pair', 'instrument'));
    const side = str(get('side', 'direction', 'type', 'buy/sell', 'buysell'));
    const entry = num(get('entry', 'entry price', 'entry_price', 'price'));
    const sl = num(get('sl', 'stop loss', 'stop_loss', 'sl price'));
    if (!callAt || !symbol || !side || entry == null || sl == null) return null;

    return {
      callAt,
      symbol,
      side,
      entry,
      sl,
      tp1: num(get('tp1', 'tp 1', 'take profit 1', 'takeprofit1')),
      tp2: num(get('tp2', 'tp 2', 'take profit 2', 'takeprofit2')),
      tp3: num(get('tp3', 'tp 3', 'take profit 3', 'takeprofit3')),
      timeframe: str(get('timeframe', 'tf', 'time frame')) || '5m',
      notes: str(get('notes', 'note', 'comment')) || undefined,
      outcome: str(get('outcome', 'result')) || undefined,
    };
  }

  async getStudyResult(ownerId: string, id: string) {
    const entry = await this.journal.findOne({ _id: id, ownerId }).lean();
    if (!entry) throw new NotFoundException('Journal entry not found');
    const analysis = await this.analysis.findOne({ journalId: entry._id }).lean();
    if (!analysis) return null;
    if (isBadStoredStudy(analysis)) return null;

    const fs = analysis.featuresSummary as { candleCount?: number } | undefined;
    const candlesUsed = fs?.candleCount ?? 0;

    return {
      entry,
      analysis,
      meta: {
        candlesUsed,
        cached: true,
        message_mr: 'जतन केलेला Study — खाली logic / स्पष्टीकरण.',
        message_en: 'Saved study — explanation below.',
      },
    };
  }

  async analyze(ownerId: string, id: string, force = false) {
    if (!force) {
      const cached = await this.getStudyResult(ownerId, id);
      if (cached) return cached;
    }

    const entry = await this.journal.findOne({ _id: id, ownerId });
    if (!entry) throw new NotFoundException('Journal entry not found');
    const hadAnalysis = await this.analysis.exists({ journalId: entry._id });
    const tf = entry.timeframe || '5m';
    const callAt = entry.callAt instanceof Date ? entry.callAt : new Date(entry.callAt);
    const prepared = await this.market.prepareJournalStudyCandles(entry.symbol, callAt, tf);
    const { primary: candles, primaryTimeframe: timeframeUsed, multi } = prepared;
    const multiCounts = Object.fromEntries(Object.entries(multi).map(([k, v]) => [k, v.length]));
    if (candles.length < 5) {
      throw new BadRequestException(
        `Candle data नाही: ${entry.symbol} call ${callAt.toISOString()}. TFs tried: 4h,1h,15m,5m (${JSON.stringify(multiCounts)}). Settings → MRPC verify, नंतर Study Again.`,
      );
    }
    const mapCandles = (list: typeof candles) =>
      list.map(c => ({
        time: c.time,
        o: c.open,
        h: c.high,
        l: c.low,
        c: c.close,
      }));
    const mappedBefore = mapCandles(candles);
    const lastCandleAt = candles.length ? new Date(candles[candles.length - 1].time).toISOString() : null;
    const afterCandles = await this.market.getCandlesAfterCall(entry.symbol, timeframeUsed, callAt, 200);
    const levelDetail = buildLevelOutcome({
      symbol: entry.symbol,
      side: entry.side,
      entry: entry.entry,
      sl: entry.sl,
      tp1: entry.tp1,
      tp2: entry.tp2,
      tp3: entry.tp3,
      callAt,
      beforeCall: mappedBefore,
      afterCall: mapCandles(afterCandles),
      declaredOutcome: entry.outcome,
    });
    const context = {
      call: {
        at: callAt.toISOString(),
        symbol: entry.symbol,
        side: entry.side,
        entry: entry.entry,
        sl: entry.sl,
        tp1: entry.tp1,
        tp2: entry.tp2,
        tp3: entry.tp3,
        timeframe: timeframeUsed,
        notes: entry.notes,
      },
      candles: mappedBefore,
      candles_by_timeframe: Object.fromEntries(
        Object.entries(multi).map(([t, rows]) => [t, mapCandles(rows)]),
      ),
      knownStrategies: [...STRATEGY_NAMES],
      level_outcome_computed: levelDetail,
      candles_after_call: mapCandles(afterCandles),
    };

    let analysisFields: Partial<CallAnalysis> = {
      strategyTags: ['MANUAL_REVIEW'],
      reasonEn: 'LLM disabled — configure Gemini in API .env.',
      reasonMr: 'Gemini बंद — API .env मध्ये LLM सेट करा.',
      featuresSummary: { candleCount: context.candles.length },
    };

    if (this.llm.enabled && context.candles.length >= 5) {
      const json = await this.llm.generateJson<{
        strategy_tags: string[];
        strategy_name: string;
        reason_mr: string;
        reason_en: string;
        reason_hi: string;
        confidence?: string;
        features: Record<string, unknown>;
      }>(
        JSON.stringify(context),
        `Explain a past journal trade in depth for a Marathi trader. Use level_outcome_computed (entry/SL/TP maths + after-call hits) and candles_by_timeframe.
Pick strategy_name from: ${STRATEGY_NAMES.join(', ')}. Never "Undetermined".
reason_mr MUST include separate paragraphs: (1) Entry या price का (2) SL का अंतर (3) TP1/TP2/TP3 प्रत्येकाचा 1R/2R/3R base (4) TP hit झाले की नाही — का (level_outcome_computed वापर).
reason_en same structure in English. reason_hi in Hindi.
Output JSON only: strategy_tags[], strategy_name, reason_mr, reason_en, reason_hi, confidence, features{}`,
      );
      if (json) {
        const name = json.strategy_name && !/^undetermined/i.test(json.strategy_name)
          ? json.strategy_name
          : 'TREND_PULLBACK';
        const bad =
          !json.reason_en ||
          (json.reason_en.toLowerCase().includes('candles') && json.reason_en.toLowerCase().includes('empty'));
        if (bad) {
          const rb = ruleBasedStudy({
            symbol: entry.symbol,
            side: entry.side,
            entry: entry.entry,
            sl: entry.sl,
            candles: context.candles,
            level: levelDetail,
          });
          analysisFields = {
            ...rb,
            featuresSummary: {
              ...rb.featuresSummary,
              candleCount: context.candles.length,
              timeframeUsed,
              multiTfCounts: multiCounts,
              callAt: callAt.toISOString(),
              lastCandleAt,
              llm_fallback: true,
              studyDetail: levelDetail,
              afterBars: afterCandles.length,
            },
          };
        } else {
          const detailBlock = composeDetailedReasonMr(levelDetail);
          analysisFields = {
            strategyTags: json.strategy_tags?.length ? json.strategy_tags : [name],
            reasonMr: `${json.reason_mr}\n\n--- तपशील (MRPC) ---\n${detailBlock}`,
            reasonEn: json.reason_en,
            reasonHi: json.reason_hi,
            featuresSummary: {
              ...json.features,
              strategy_name: name,
              confidence: json.confidence,
              candleCount: context.candles.length,
              timeframeUsed,
              multiTfCounts: multiCounts,
              callAt: callAt.toISOString(),
              lastCandleAt,
              studyDetail: levelDetail,
              afterBars: afterCandles.length,
            },
          };
        }
      }
    }

    if (
      context.candles.length >= 5 &&
      (!analysisFields.reasonEn || analysisFields.reasonEn.includes('LLM disabled'))
    ) {
      const rb = ruleBasedStudy({
        symbol: entry.symbol,
        side: entry.side,
        entry: entry.entry,
        sl: entry.sl,
        candles: context.candles,
        level: levelDetail,
      });
      analysisFields = {
        ...rb,
        featuresSummary: {
          ...rb.featuresSummary,
          candleCount: context.candles.length,
          timeframeUsed,
          multiTfCounts: multiCounts,
          callAt: callAt.toISOString(),
          lastCandleAt,
          afterBars: afterCandles.length,
          studyDetail: levelDetail,
        },
      };
    }

    const saved = await this.analysis.findOneAndUpdate(
      { journalId: entry._id },
      { journalId: entry._id, ...analysisFields },
      { upsert: true, returnDocument: 'after' },
    );
    await this.recordLearnedFromAnalysis(ownerId, saved, !hadAnalysis);
    return {
      entry,
      analysis: saved,
      meta: {
        candlesUsed: context.candles.length,
        timeframeUsed,
        multiTfCounts: multiCounts,
        callAt: callAt.toISOString(),
        lastCandleAt,
        cached: false,
        message_mr:
          context.candles.length < 10
            ? 'फार कमी candles — call तारीख आणि MRPC verify तपासा.'
            : `अभ्यास पूर्ण (${timeframeUsed}, TF counts: ${JSON.stringify(multiCounts)}).`,
      },
    };
  }

  private strategyNameFromAnalysis(analysis: CallAnalysis | Record<string, unknown>): string | undefined {
    const fs = (analysis.featuresSummary ?? {}) as { strategy_name?: string };
    const tags = ((analysis as CallAnalysis).strategyTags ?? []) as string[];
    const raw = fs.strategy_name ?? tags[0];
    if (!raw || /^undetermined$/i.test(raw) || /^MANUAL_REVIEW$/i.test(raw)) return undefined;
    return raw;
  }

  private async upsertLearned(ownerId: string, name: string, tags: string[], description?: string, increment = true) {
    if (!name || /^undetermined$/i.test(name)) return;
    const update: Record<string, unknown> = { $set: { tags, description }, $setOnInsert: { enabled: true, ownerId } };
    if (increment) update.$inc = { occurrenceCount: 1 };
    await this.strategies.findOneAndUpdate({ ownerId, name }, update, { upsert: true });
  }

  /** After every Study save — was missing on LLM fallback path. */
  private async recordLearnedFromAnalysis(ownerId: string, analysis: CallAnalysis, countThisCall: boolean) {
    const name = this.strategyNameFromAnalysis(analysis);
    if (!name) return;
    const tags = analysis.strategyTags ?? [name];
    const description = analysis.reasonEn ?? analysis.reasonMr;
    if (countThisCall) {
      await this.upsertLearned(ownerId, name, tags, description, true);
      return;
    }
    const exists = await this.strategies.exists({ ownerId, name });
    if (!exists) {
      await this.upsertLearned(ownerId, name, tags, description, true);
    }
  }

  /** Rebuild learned_strategies counts from saved call_analysis (fixes older studies). */
  async rebuildLearnedFromStudies(ownerId: string): Promise<{ strategies: number; calls: number }> {
    const journalIds = await this.journal.find({ ownerId }).select('_id').lean();
    const idSet = new Set(journalIds.map(j => String(j._id)));
    const analyses = await this.analysis
      .find({ journalId: { $in: journalIds.map(j => j._id) } })
      .select('journalId strategyTags reasonEn featuresSummary')
      .lean();
    const byName = new Map<string, { tags: string[]; description?: string; journalIds: Set<string> }>();

    for (const a of analyses) {
      const name = this.strategyNameFromAnalysis(a);
      if (!name) continue;
      let row = byName.get(name);
      if (!row) {
        row = { tags: a.strategyTags ?? [name], description: a.reasonEn, journalIds: new Set() };
        byName.set(name, row);
      }
      if (!idSet.has(String(a.journalId))) continue;
      row.journalIds.add(String(a.journalId));
      if (a.strategyTags?.length) row.tags = a.strategyTags;
      if (a.reasonEn) row.description = a.reasonEn;
    }

    let calls = 0;
    for (const [name, row] of byName) {
      calls += row.journalIds.size;
      const existing = await this.strategies.findOne({ ownerId, name }).lean();
      await this.strategies.findOneAndUpdate(
        { ownerId, name },
        {
          $set: {
            tags: row.tags,
            description: row.description,
            occurrenceCount: row.journalIds.size,
            enabled: existing?.enabled !== false,
          },
          $setOnInsert: { enabled: true, ownerId },
        },
        { upsert: true },
      );
    }
    return { strategies: byName.size, calls };
  }

  async listStrategies(ownerId: string) {
    let list = await this.strategies.find({ ownerId }).sort({ occurrenceCount: -1 }).lean();
    const journalIds = await this.journal.find({ ownerId }).select('_id').lean();
    const studyCount = journalIds.length
      ? await this.analysis.countDocuments({ journalId: { $in: journalIds.map(j => j._id) } })
      : 0;
    if (!list.length && studyCount > 0) {
      await this.rebuildLearnedFromStudies(ownerId);
      list = await this.strategies.find({ ownerId }).sort({ occurrenceCount: -1 }).lean();
    }
    return list;
  }

  async setStrategyEnabled(ownerId: string, name: string, enabled: boolean) {
    const decoded = decodeURIComponent(name).trim();
    if (!decoded) throw new NotFoundException('Strategy not found');
    const doc = await this.strategies
      .findOneAndUpdate({ ownerId, name: decoded }, { $set: { enabled } }, { returnDocument: 'after' })
      .lean();
    if (!doc) throw new NotFoundException('Strategy not found');
    return doc;
  }

  getAnalysis(journalId: string) {
    return this.analysis.findOne({ journalId: new Types.ObjectId(journalId) }).lean();
  }
}