import {
  normalizeSymbol,
  ParseDraft,
  SKIP_SYMBOLS,
  stripMessageNoise,
  validateGeometry,
} from './parse-telegram-group-signal.util';
import { SignalDirection, SignalEntryType } from './telegram-group-signal.types';

/**
 * User-taught message formats ("parser templates").
 *
 * The user pastes one full message and, separately, only the lines that matter
 * (entry, SL, TPs, optionally symbol / side). From that we learn the words in front
 * of each price. New messages are read with those words; prices may be anything.
 * Deterministic: no AI, no guessing beyond the taught words.
 */

export type ParserRuleRole = 'entry' | 'sl' | 'tp' | 'symbol' | 'side';
export type ParserLineRole = ParserRuleRole | 'ignore';

/** Label tokens: plain words, or `{SIDE}` (BUY/SELL/LONG/SHORT) or `{N}` (TP index). */
export type ParserRule = { role: ParserRuleRole; label: string[] };

export type ParserTemplateLike = {
  rules: ParserRule[];
  defaultSymbol?: string;
};

export type ParserLineReport = {
  text: string;
  role: ParserLineRole;
  label: string[];
  foundInMessage: boolean;
  note?: string;
};

export type ParsedTemplateSignal = {
  symbol: string;
  direction: SignalDirection;
  entry: { type: SignalEntryType; price: number | null; low: number | null; high: number | null };
  stopLoss: number | null;
  targets: Array<{ target: number; price: number }>;
};

export type TemplateParseResult =
  | { ok: true; signal: ParsedTemplateSignal }
  | { ok: false; reason: string };

const SIDE_WORDS = ['BUY', 'SELL', 'LONG', 'SHORT'];
const SIDE_RE = /\b(BUY|SELL|LONG|SHORT)\b/i;
/** A price: optional $/€, thousands separators. */
const PRICE = String.raw`[$€]?\s*(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)`;
/** A price that is not glued to a word ("TP1" is a label, not a price). */
const FREE_PRICE = String.raw`(?<![A-Za-z0-9.,])${PRICE}`;
const ZONE_SEP = String.raw`\s*(?:-|–|—|~|to|\/)\s*`;
const KNOWN_SYMBOL_RE = new RegExp(
  String.raw`\b(XAUUSD|XAGUSD|GOLD|XAU|BTCUSD|ETHUSD|US30|NAS100|US100|SPX500|US500|GER40|DE40|UK100|JP225|USOIL|UKOIL|` +
    String.raw`(?:EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY)(?:EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY))\b`,
  'i',
);

export const PARSER_TEMPLATE_LIMITS = {
  sampleMessageChars: 6000,
  selectedTextChars: 3000,
  maxLines: 30,
  maxTemplatesPerOwner: 100,
};

function toSide(raw: string): SignalDirection {
  const s = raw.toUpperCase();
  return s === 'BUY' || s === 'LONG' ? 'BUY' : 'SELL';
}

function priceOf(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.replace(/[$€\s,]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Second price of a zone. Channels often write only its last digits: "3695/97" is 3695–3697 and
 * "3698/02" is 3698–3702. The missing leading digits are taken so the result is the closest to the first price.
 */
function zoneEndOf(a: number, rawB: string | undefined): number | undefined {
  const b = priceOf(rawB);
  if (b === undefined || !rawB) return b;
  const digits = rawB.replace(/[$€\s,]/g, '').split('.')[0]!.length;
  // "150.20/40" shortens the decimals, not the whole number: leave it alone.
  const sameForm = Number.isInteger(a) || rawB.includes('.');
  if (digits >= String(Math.trunc(a)).length || !sameForm) return b;
  const step = 10 ** digits;
  const base = Math.floor(a / step) * step + b;
  const nearest = [base - step, base, base + step].reduce((x, y) => (Math.abs(y - a) < Math.abs(x - a) ? y : x));
  return Math.round(nearest * 1e5) / 1e5;
}

function compact(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toUpperCase();
}

function wordTokens(text: string): string[] {
  return text.match(/[A-Za-z]+|\d+/g) ?? [];
}

function firstPriceIndex(line: string): number {
  const m = new RegExp(FREE_PRICE).exec(line);
  return m ? m.index : -1;
}

/** Guess what a selected line is for. */
export function detectLineRole(line: string): ParserLineRole {
  const hasPrice = firstPriceIndex(line) >= 0;
  if (/\b(?:SL|S\/L|STOP\s*LOSS|STOPLOSS|STOP)\b/i.test(line) && hasPrice) return 'sl';
  if (/\b(?:TP|T\/P|TARGET|TARGETS|TAKE\s*PROFIT|TGT)\s*\d*/i.test(line) && hasPrice) return 'tp';
  if (SIDE_RE.test(line) && hasPrice) return 'entry';
  if (/\b(?:ENTRY|ENTER|PRICE|OPEN)\b|@/i.test(line) && hasPrice) return 'entry';
  if (SIDE_RE.test(line)) return 'side';
  if (/#\s*[A-Z]{3,}/i.test(line) || KNOWN_SYMBOL_RE.test(line)) return 'symbol';
  return 'ignore';
}

/** Words in front of the price (or of the symbol for a symbol line), generalised. */
function labelFor(line: string, role: ParserRuleRole): string[] {
  if (role === 'symbol') {
    const hash = /#\s*([A-Z][A-Z0-9]{2,11})/i.exec(line);
    const known = hash ? null : KNOWN_SYMBOL_RE.exec(line);
    const at = hash ? hash.index : known ? known.index : -1;
    if (at < 0) return [];
    const before = wordTokens(line.slice(0, at));
    return hash ? [...before, '#'] : before;
  }
  if (role === 'side') {
    const m = SIDE_RE.exec(line);
    return m ? [...wordTokens(line.slice(0, m.index)), '{SIDE}'] : [];
  }
  const at = firstPriceIndex(line);
  const tokens = wordTokens(at >= 0 ? line.slice(0, at) : line).map((t) =>
    SIDE_WORDS.includes(t.toUpperCase()) ? '{SIDE}' : t.toUpperCase(),
  );
  if (role === 'tp' && tokens.length > 1 && /^\d+$/.test(tokens[tokens.length - 1]!)) {
    tokens[tokens.length - 1] = '{N}';
  }
  return tokens;
}

/**
 * Learn rules from a full message and the lines the user wants.
 * `roles` (same order as the selected lines) overrides the guessed role per line.
 */
export function learnParserTemplate(input: {
  sampleMessage: string;
  selectedText: string;
  roles?: Array<ParserLineRole | null | undefined>;
}): { rules: ParserRule[]; lines: ParserLineReport[]; warnings: string[] } {
  const full = compact(stripMessageNoise(input.sampleMessage));
  const lines = stripMessageNoise(input.selectedText)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, PARSER_TEMPLATE_LIMITS.maxLines);

  const reports: ParserLineReport[] = [];
  const rules: ParserRule[] = [];
  const seen = new Set<string>();
  const warnings: string[] = [];

  lines.forEach((text, i) => {
    const override = input.roles?.[i];
    const role: ParserLineRole = override ?? detectLineRole(text);
    const foundInMessage = full.includes(compact(text));
    const report: ParserLineReport = { text, role, label: [], foundInMessage };
    if (!foundInMessage) report.note = 'This line is not in the full message.';
    if (role !== 'ignore') {
      const label = labelFor(text, role);
      report.label = label;
      const needsWord = role === 'sl' || role === 'tp' || role === 'entry';
      if (needsWord && label.length === 0) {
        report.note = 'No word in front of the price; this line cannot be recognised later.';
      } else if (role === 'symbol' && label.length === 0) {
        report.note = 'Symbol is read automatically (#SYMBOL or a known pair).';
      } else {
        const key = `${role}:${label.join(' ')}`;
        if (!seen.has(key)) {
          seen.add(key);
          rules.push({ role, label });
        }
      }
    }
    reports.push(report);
  });

  const has = (r: ParserRuleRole) => rules.some((x) => x.role === r);
  if (!has('entry')) warnings.push('No entry line (e.g. "BUY 4000").');
  if (!has('sl')) warnings.push('No stop loss line.');
  if (!has('tp')) warnings.push('No TP line.');
  if (has('entry') && !rules.some((r) => r.role === 'entry' && r.label.includes('{SIDE}')) && !has('side')) {
    warnings.push('BUY/SELL is not on the entry line; it will be taken from the message when only one of them appears.');
  }
  return { rules, lines: reports, warnings };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Regex source for a label; captures `side` / `n` when present. */
function labelSource(label: string[]): string {
  const parts = label.map((t) => {
    if (t === '{SIDE}') return '(?<side>BUY|SELL|LONG|SHORT)';
    if (t === '{N}') return String.raw`(?<n>\d{1,2})(?!\d)`;
    if (t === '#') return '#';
    return escapeRe(t);
  });
  return String.raw`(?:^|[^A-Za-z0-9])` + parts.join(String.raw`[^A-Za-z0-9\n]*`);
}

type PriceHit = { a: number; b?: number; side?: SignalDirection; n?: number };

function priceHits(text: string, label: string[], allowZone: boolean): PriceHit[] {
  const src =
    labelSource(label) +
    String.raw`[^0-9\n]{0,40}?(?<a>${FREE_PRICE})` +
    (allowZone ? String.raw`(?:${ZONE_SEP}(?<b>${PRICE}))?` : '');
  const re = new RegExp(src, 'gim');
  const out: PriceHit[] = [];
  for (const m of text.matchAll(re)) {
    const g = m.groups ?? {};
    const a = priceOf(g.a);
    if (a === undefined) continue;
    out.push({
      a,
      b: zoneEndOf(a, g.b),
      side: g.side ? toSide(g.side) : undefined,
      n: g.n ? Number(g.n) : undefined,
    });
  }
  return out;
}

function autoSymbol(text: string): string | undefined {
  for (const m of text.matchAll(/#\s*([A-Z][A-Z0-9]{2,11})\b/gi)) {
    const sym = normalizeSymbol(m[1]!);
    if (!SKIP_SYMBOLS.has(sym)) return sym;
  }
  const known = KNOWN_SYMBOL_RE.exec(text);
  return known ? normalizeSymbol(known[1]!) : undefined;
}

function ruleSymbol(text: string, label: string[]): string | undefined {
  if (label.length === 0) return undefined;
  const src = labelSource(label) + String.raw`[^A-Za-z0-9\n]{0,6}(?<sym>[A-Z][A-Z0-9]{2,11})\b`;
  const m = new RegExp(src, 'im').exec(text);
  const sym = m?.groups?.sym ? normalizeSymbol(m.groups.sym) : undefined;
  return sym && !SKIP_SYMBOLS.has(sym) ? sym : undefined;
}

/** Read a message with a template. */
export function applyParserTemplate(template: ParserTemplateLike, rawText: string): TemplateParseResult {
  const text = stripMessageNoise(rawText);
  const rules = template.rules ?? [];
  const byRole = (r: ParserRuleRole) => rules.filter((x) => x.role === r);
  if (byRole('entry').length === 0) return { ok: false, reason: 'Template has no entry line.' };

  const entries = byRole('entry').flatMap((r) => priceHits(text, r.label, true));
  if (entries.length === 0) return { ok: false, reason: 'Entry line not found in message.' };
  const sls = byRole('sl').flatMap((r) => priceHits(text, r.label, false));

  const targets = new Map<number, number>();
  for (const rule of byRole('tp')) {
    let seq = 1;
    for (const hit of priceHits(text, rule.label, false)) {
      let idx = hit.n ?? seq;
      while (hit.n === undefined && targets.has(idx)) idx += 1;
      if (!targets.has(idx)) targets.set(idx, hit.a);
      seq = idx + 1;
    }
  }

  // Direction when the entry line has no BUY/SELL word.
  let fallbackSide: SignalDirection | undefined;
  for (const rule of byRole('side')) {
    const m = new RegExp(labelSource(rule.label), 'im').exec(text);
    if (m?.groups?.side) {
      fallbackSide = toSide(m.groups.side);
      break;
    }
  }
  if (!fallbackSide) {
    const sides = new Set([...text.matchAll(/\b(BUY|SELL|LONG|SHORT)\b/gi)].map((m) => toSide(m[1]!)));
    if (sides.size === 1) fallbackSide = [...sides][0];
  }

  let symbol: string | undefined;
  for (const rule of byRole('symbol')) {
    symbol = ruleSymbol(text, rule.label);
    if (symbol) break;
  }
  symbol = symbol ?? autoSymbol(text) ?? (template.defaultSymbol?.trim() ? normalizeSymbol(template.defaultSymbol) : undefined);
  if (!symbol) return { ok: false, reason: 'Symbol not found in message; set a default symbol on the template.' };

  // Try entry/SL pairs in message order; keep the first that makes a valid trade
  // (skips lines such as "BUY 2 / SELL 1").
  let firstReason: string | undefined;
  const slCandidates: Array<number | undefined> = sls.length ? sls.map((s) => s.a) : [undefined];
  for (const e of entries) {
    const direction = e.side ?? fallbackSide;
    if (!direction) {
      firstReason ??= 'BUY/SELL is unclear in this message.';
      continue;
    }
    const zone = e.b !== undefined && e.b !== e.a;
    for (const sl of slCandidates) {
      const draft: ParseDraft = {
        symbol,
        direction,
        entryType: zone ? 'ZONE' : 'FIXED',
        entryPrice: zone ? undefined : e.a,
        entryLow: zone ? Math.min(e.a, e.b!) : undefined,
        entryHigh: zone ? Math.max(e.a, e.b!) : undefined,
        stopLoss: sl,
        targets,
      };
      const reason = validateGeometry(draft);
      if (!reason) {
        return {
          ok: true,
          signal: {
            symbol,
            direction,
            entry: zone
              ? { type: 'ZONE', price: null, low: draft.entryLow!, high: draft.entryHigh! }
              : { type: 'FIXED', price: e.a, low: null, high: null },
            stopLoss: sl ?? null,
            targets: [...targets.entries()].sort((a, b) => a[0] - b[0]).map(([target, price]) => ({ target, price })),
          },
        };
      }
      firstReason ??= reason;
    }
  }
  return { ok: false, reason: firstReason ?? 'Message does not match the template.' };
}
