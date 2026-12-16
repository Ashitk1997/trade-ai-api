import { applyParserTemplate, learnParserTemplate } from './telegram-parser-template.util';

const SAMPLE = `💡 नवीन alert आहे — BUY सिग्नलनुसार plan करा. मिक्स असेल तर लहान lot + tight SL.
🌍 🟢 BUY 2 / SELL 1 · watch BTCUSD 1h→BUY

📊  VOLATILITY EXPANSION
━━━━━━━━━━━━━━━━━━━━

#BTCUSD  🟢  BUY  47787.00
Timeframe: 5m
AI chart pattern

Stop Loss       47685.00  ❌
Risk (pips)     102

━━━━━━━━━━━━━━━━━━━━
🎯  TARGETS
━━━━━━━━━━━━━━━━━━━━

TP①  47889.00

TP②  47991.00

TP③  48093.00

━━━━━━━━━━━━━━━━━━━━
Scores T/N/S: 35.8 / -1.8 / -43.0
Social: Crypto Fear & Greed: 7 (Extreme Fear)
BTCUSD 5m: tech 35.8, news -1.8, social -43.0 → BUY
━━━━━━━━━━━━━━━━━━━━
🕐  6:57 pm  ·  IST
━━━━━━━━━━━━━━━━━━━━

⚠️  DISCLAIMER
Not SEBI registered. Educational only — not investment advice.`;

const SELECTED = `BUY  47787.00
Stop Loss       47685.00  ❌
TP①  47889.00

TP②  47991.00

TP③  48093.00`;

function learn() {
  return learnParserTemplate({ sampleMessage: SAMPLE, selectedText: SELECTED });
}

describe('parser templates', () => {
  it('learns entry, SL and one TP rule from the selected lines', () => {
    const { rules, lines, warnings } = learn();
    expect(lines.map((l) => l.role)).toEqual(['entry', 'sl', 'tp', 'tp', 'tp']);
    expect(lines.every((l) => l.foundInMessage)).toBe(true);
    expect(rules).toEqual([
      { role: 'entry', label: ['{SIDE}'] },
      { role: 'sl', label: ['STOP', 'LOSS'] },
      { role: 'tp', label: ['TP', '{N}'] },
    ]);
    expect(warnings).toEqual([]);
  });

  it('reads the sample, skipping "BUY 2 / SELL 1" and Risk/Scores lines', () => {
    const res = applyParserTemplate({ rules: learn().rules }, SAMPLE);
    expect(res).toEqual({
      ok: true,
      signal: {
        symbol: 'BTCUSD',
        direction: 'BUY',
        entry: { type: 'FIXED', price: 47787, low: null, high: null },
        stopLoss: 47685,
        targets: [
          { target: 1, price: 47889 },
          { target: 2, price: 47991 },
          { target: 3, price: 48093 },
        ],
      },
    });
  });

  it('reads a SELL message with other prices and a fourth TP', () => {
    const msg = SAMPLE.replace('🟢  BUY  47787.00', '🔴  SELL  3990.50')
      .replace('#BTCUSD', '#XAUUSD')
      .replace('47685.00', '3998.00')
      .replace('47889.00', '3985.00')
      .replace('47991.00', '3980.00')
      .replace('48093.00', '3975.00\n\nTP④  3970.00');
    const res = applyParserTemplate({ rules: learn().rules }, msg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.signal.symbol).toBe('XAUUSD');
    expect(res.signal.direction).toBe('SELL');
    expect(res.signal.entry.price).toBe(3990.5);
    expect(res.signal.stopLoss).toBe(3998);
    expect(res.signal.targets.map((t) => t.price)).toEqual([3985, 3980, 3975, 3970]);
  });

  it('reads a zone entry', () => {
    const msg = SAMPLE.replace('BUY  47787.00', 'BUY  47787.00 - 47750');
    const res = applyParserTemplate({ rules: learn().rules }, msg);
    expect(res.ok && res.signal.entry).toEqual({ type: 'ZONE', price: null, low: 47750, high: 47787 });
  });

  describe('short zone entry (only the last digits of the second price)', () => {
    const msg = (entry: string, side = 'SELL') =>
      side === 'SELL'
        ? `#XAUUSD SELL ${entry}\n\nTP1⃣ 3672\n\nTP2⃣ 3623\n\nTP3⃣ 3594\n\nSL 3715❌`
        : `#XAUUSD BUY ${entry}\n\nTP1⃣ 3720\n\nTP2⃣ 3750\n\nTP3⃣ 3790\n\nSL 3680❌`;
    const { rules } = learnParserTemplate({ sampleMessage: msg('3695/97'), selectedText: msg('3695/97') });

    it('reads the whole message', () => {
      const res = applyParserTemplate({ rules }, msg('3695/97'));
      expect(res).toEqual({
        ok: true,
        signal: {
          symbol: 'XAUUSD',
          direction: 'SELL',
          entry: { type: 'ZONE', price: null, low: 3695, high: 3697 },
          stopLoss: 3715,
          targets: [
            { target: 1, price: 3672 },
            { target: 2, price: 3623 },
            { target: 3, price: 3594 },
          ],
        },
      });
    });

    it.each([
      ['3697/95', 'SELL', 3695, 3697],
      ['3698/02', 'SELL', 3698, 3702],
      ['3702/698', 'SELL', 3698, 3702],
      ['3695-97', 'BUY', 3695, 3697],
      ['3695.5/97.5', 'BUY', 3695.5, 3697.5],
      ['3695/3697', 'BUY', 3695, 3697],
    ])('%s %s', (entry, side, low, high) => {
      const res = applyParserTemplate({ rules }, msg(entry, side));
      expect(res.ok && res.signal.entry).toEqual({ type: 'ZONE', price: null, low, high });
    });
  });

  it('uses the default symbol when the message has none', () => {
    const { rules } = learnParserTemplate({
      sampleMessage: 'Buy now 4000\nSL 3990\nTP 4010\nTP 4020',
      selectedText: 'Buy now 4000\nSL 3990\nTP 4010',
    });
    const msg = 'Buy now 4100\nSL 4090\nTP 4110\nTP 4120';
    expect(applyParserTemplate({ rules }, msg)).toEqual({
      ok: false,
      reason: 'Symbol not found in message; set a default symbol on the template.',
    });
    const res = applyParserTemplate({ rules, defaultSymbol: 'gold' }, msg);
    expect(res.ok && res.signal).toMatchObject({
      symbol: 'XAUUSD',
      direction: 'BUY',
      stopLoss: 4090,
      targets: [
        { target: 1, price: 4110 },
        { target: 2, price: 4120 },
      ],
    });
  });

  it('takes the side from the message when the entry line has none, and refuses when unclear', () => {
    const { rules, warnings } = learnParserTemplate({
      sampleMessage: 'XAUUSD SELL\nEntry: 4000\nSL: 4010\nTarget 1: 3990',
      selectedText: 'Entry: 4000\nSL: 4010\nTarget 1: 3990',
    });
    expect(warnings.some((w) => w.includes('BUY/SELL'))).toBe(true);
    const ok = applyParserTemplate({ rules }, 'XAUUSD SELL\nEntry: 4100\nSL: 4110\nTarget 1: 4090');
    expect(ok.ok && ok.signal.direction).toBe('SELL');
    const unclear = applyParserTemplate({ rules }, 'XAUUSD SELL (not BUY)\nEntry: 4100\nSL: 4110\nTarget 1: 4090');
    expect(unclear).toEqual({ ok: false, reason: 'BUY/SELL is unclear in this message.' });
  });

  it('rejects wrong geometry instead of guessing', () => {
    const msg = SAMPLE.replace('47685.00', '47900.00');
    const res = applyParserTemplate({ rules: learn().rules }, msg);
    expect(res.ok).toBe(false);
  });

  it('lets the user override a guessed role and flags lines missing from the message', () => {
    const { lines, rules } = learnParserTemplate({
      sampleMessage: 'GOLD BUY 4000\nExit 3990\nTP 4010',
      selectedText: 'GOLD BUY 4000\nExit 3990\nTP 4010\nTP 9999',
      roles: [null, 'sl', null, null],
    });
    expect(lines[1]).toMatchObject({ role: 'sl', label: ['EXIT'] });
    expect(lines[3]!.foundInMessage).toBe(false);
    const res = applyParserTemplate({ rules }, 'GOLD BUY 4100\nExit 4090\nTP 4110');
    expect(res.ok && res.signal).toMatchObject({ symbol: 'XAUUSD', stopLoss: 4090, entry: { price: 4100 } });
  });
});
