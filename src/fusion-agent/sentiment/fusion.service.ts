import { Injectable } from '@nestjs/common';
import { computeFusionScalpLevels } from '../common/fusion-levels.util';
import { TechnicalSentimentService } from './technical-sentiment.service';
import { NewsSentimentService, NewsItem } from './news-sentiment.service';
import { SocialSentimentService } from './social-sentiment.service';
import { SettingsService } from '../settings/settings.service';
import { MarketDataService } from '../market-data/market-data.service';
import { atr } from '../common/indicators';
import { ConfigService } from '@nestjs/config';
import { defaultSymbols } from '../common/config.helpers';
import { shouldSkipSymbolAlerts } from '../common/market-hours';
import { LlmService } from '../llm/llm.service';
import { LearnedStrategyAlertsService } from '../strategies/learned-strategy-alerts.service';
import { summarizeMarketBias, type MarketBiasSummary } from './market-bias.util';

export type FusionDecision = 'BUY' | 'SELL' | 'WAIT';

export interface SymbolFusionResult {
  symbol: string;
  timeframe: string;
  decision: FusionDecision;
  finalScore: number;
  technicalScore: number;
  newsScore: number;
  socialScore: number;
  technicalPerTf: Record<string, number>;
  newsItems: NewsItem[];
  socialDetail: string;
  entry?: number;
  sl?: number;
  tp1?: number;
  tp2?: number;
  tp3?: number;
  pulseSummary: string;
  geminiExplain?: string;
  learnedStrategy?: string;
  learnedStrategyCount?: number;
  learnedStrategyNote?: string;
  signalStrategy?: string;
  signalStrategySource?: 'journal' | 'ai' | 'fusion';
}

export interface MarketPulseResult {
  evaluatedAt: string;
  marketPulse: string;
  symbols: SymbolFusionResult[];
  bias?: MarketBiasSummary;
}

export type { MarketBias, MarketBiasSummary } from './market-bias.util';

@Injectable()
export class FusionService {
  constructor(
    private readonly technical: TechnicalSentimentService,
    private readonly news: NewsSentimentService,
    private readonly social: SocialSentimentService,
    private readonly settings: SettingsService,
    private readonly market: MarketDataService,
    private readonly config: ConfigService,
    private readonly llm: LlmService,
    private readonly learnedAlerts: LearnedStrategyAlertsService,
  ) {}

  private decisionFromScore(score: number, minScore: number): FusionDecision {
    if (score >= minScore) return 'BUY';
    if (score <= -minScore) return 'SELL';
    return 'WAIT';
  }

  private async levelsFor(symbol: string, timeframe: string, side: FusionDecision) {
    if (side === 'WAIT') return {};
    return this.computeLevels(symbol, timeframe, side);
  }

  private async computeLevels(symbol: string, timeframe: string, side: 'BUY' | 'SELL') {
    const candles = await this.market.getClosesForAnalysis(symbol, timeframe, 50);
    if (!candles.length) return {};
    const last = candles[candles.length - 1];
    const highs = candles.map(c => c.high);
    const lows = candles.map(c => c.low);
    const closes = candles.map(c => c.close);
    const a = atr(highs, lows, closes) ?? last.close * 0.001;
    const { entry, sl, tp1, tp2, tp3 } = computeFusionScalpLevels(
      symbol,
      timeframe,
      side,
      last.close,
      a,
    );
    return { entry, sl, tp1, tp2, tp3 };
  }

  async evaluateSymbol(ownerId: string, symbol: string, alertTf: string): Promise<SymbolFusionResult> {
    const settings = await this.settings.getOrCreate(ownerId);
    const wT = settings.weightTechnical;
    const wN = settings.weightNews;
    const wS = settings.weightSocial;
    const wSum = wT + wN + wS || 1;

    const tech = await this.technical.scoreForAlertTimeframe(symbol, alertTf);
    const newsData = await this.news.fetchForSymbol(symbol);
    const socialData = await this.social.scoreForSymbol(symbol);

    let finalScore = (tech.score * wT + newsData.score * wN + socialData.score * wS) / wSum;
    const minScore = Number(this.config.get('SIGNAL_MIN_SCORE') ?? 70) / 10;
    const fusionDecision = this.decisionFromScore(finalScore, minScore);
    let decision = fusionDecision;

    const minOcc =
      settings.learnedStrategyMinOccurrence ??
      Number(this.config.get('LEARNED_STRATEGY_MIN_OCCURRENCE') ?? 1);
    const learnedOn =
      settings.learnedStrategyAlertsEnabled ?? this.config.get('LEARNED_STRATEGY_ALERTS') !== 'false';

    let learnedStrategy: string | undefined;
    let learnedStrategyCount: number | undefined;
    let learnedStrategyNote: string | undefined;
    let signalStrategy: string | undefined;
    let signalStrategySource: 'journal' | 'ai' | 'fusion' | undefined;

    const chartMatches = fusionDecision !== 'WAIT' ? await this.learnedAlerts.detectChartMatches(symbol, alertTf) : [];
    const chartBest =
      fusionDecision !== 'WAIT' ? this.learnedAlerts.bestForSide(chartMatches, fusionDecision) : undefined;

    if (learnedOn && decision !== 'WAIT') {
      const hasLearned = await this.learnedAlerts.hasQualified(ownerId, minOcc);
      if (hasLearned) {
        const matches = await this.learnedAlerts.matchForSymbol(ownerId, symbol, alertTf, minOcc);
        const aligned = matches.find((m) => m.side === decision && m.strength >= 0.42);
        if (aligned) {
          learnedStrategy = aligned.name;
          learnedStrategyCount = aligned.occurrenceCount;
          finalScore += aligned.strength * 0.75;
          learnedStrategyNote = `Journal match: ${aligned.name} (${aligned.occurrenceCount}× study)`;
        } else if (this.config.get('FUSION_JOURNAL_GATE_STRICT') === 'true') {
          decision = 'WAIT';
          learnedStrategyNote =
            'Journal gate (strict): fusion move blocked — no matching journal pattern on chart';
        } else {
          learnedStrategyNote = 'Fusion signal (journal study on — no pattern match on this bar)';
        }
      }
    }

    if (decision !== 'WAIT') {
      if (learnedStrategy) {
        signalStrategy = learnedStrategy;
        signalStrategySource = 'journal';
      } else if (chartBest && chartBest.strength >= 0.4) {
        signalStrategy = chartBest.name;
        signalStrategySource = 'ai';
        learnedStrategy = chartBest.name;
      } else {
        signalStrategy =
          decision === 'BUY' ? 'FUSION_BULLISH' : decision === 'SELL' ? 'FUSION_BEARISH' : undefined;
        signalStrategySource = 'fusion';
        learnedStrategy = signalStrategy;
      }
    }

    const levels = await this.levelsFor(symbol, alertTf, decision);

    const pulseSummary = `${symbol} ${alertTf}: tech ${tech.score.toFixed(1)}, news ${newsData.score.toFixed(1)}, social ${socialData.score.toFixed(1)} → ${decision}${
      fusionDecision !== decision ? ` (was ${fusionDecision})` : ''
    }${learnedStrategyNote ? ` | ${learnedStrategyNote}` : ''}`;

    let geminiExplain: string | undefined;
    const geminiOnAlerts = this.config.get('ALERT_GEMINI_EXPLAIN') !== 'false';
    if (this.llm.enabled && geminiOnAlerts && decision !== 'WAIT') {
      const json = await this.llm.generateJson<{ reason_mr: string; reason_en: string }>(
        JSON.stringify({
          symbol,
          timeframe: alertTf,
          decision,
          finalScore,
          technical: tech,
          newsHeadlines: newsData.items.map(i => i.title).slice(0, 8),
          social: socialData.detail,
        }),
        'You are a trading assistant. Use ONLY the JSON facts. Output JSON: { "reason_mr": string (Marathi, 2-4 sentences), "reason_en": string }. Never invent prices.',
      );
      geminiExplain = json ? `${json.reason_mr}\n\n${json.reason_en}` : undefined;
    }

    return {
      symbol,
      timeframe: alertTf,
      decision,
      finalScore,
      technicalScore: tech.score,
      newsScore: newsData.score,
      socialScore: socialData.score,
      technicalPerTf: tech.perTf,
      newsItems: newsData.items,
      socialDetail: socialData.detail,
      pulseSummary,
      geminiExplain,
      learnedStrategy,
      learnedStrategyCount,
      learnedStrategyNote,
      signalStrategy,
      signalStrategySource,
      ...levels,
    };
  }

  async evaluateMarket(ownerId: string): Promise<MarketPulseResult> {
    const { visible } = await this.settings.symbolView(ownerId);
    // Only the symbols that are on under My symbols: no alert, push, Telegram or market guide for the rest.
    const symbols = defaultSymbols(this.config).filter(visible);
    const settings = await this.settings.getOrCreate(ownerId);
    const results: SymbolFusionResult[] = [];

    for (const symbol of symbols) {
      if (shouldSkipSymbolAlerts(symbol)) continue;
      const tfs = this.settings.effectiveAlertTimeframes(symbol, settings);
      for (const tf of tfs) {
        results.push(await this.evaluateSymbol(ownerId, symbol, tf));
      }
    }

    const evaluatedAt = new Date().toISOString();
    const minScoreForAlert = Number(this.config.get('SIGNAL_MIN_SCORE') ?? 70) / 10;
    const draft = { evaluatedAt, marketPulse: '', symbols: results };
    const bias = summarizeMarketBias(draft, minScoreForAlert);
    return { ...draft, marketPulse: bias.marketPulse, bias };
  }
}