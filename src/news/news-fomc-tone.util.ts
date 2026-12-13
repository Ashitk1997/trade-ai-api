export type FomcTone = 'HAWKISH' | 'DOVISH' | 'NEUTRAL';

const HAWKISH = [
  'higher for longer',
  'inflation',
  'tighten',
  'tightening',
  'rate hike',
  'raised',
  'restrictive',
  'hawkish',
];
const DOVISH = [
  'rate cut',
  'lowered',
  'easing',
  'accommodative',
  'patient',
  'dovish',
  'downside risks',
  'softening',
];

export function scoreFomcText(text: string): { tone: FomcTone; note: string } {
  const lower = text.toLowerCase();
  let hawk = 0;
  let dove = 0;
  for (const w of HAWKISH) if (lower.includes(w)) hawk += 1;
  for (const w of DOVISH) if (lower.includes(w)) dove += 1;
  if (hawk > dove && hawk >= 2) {
    return { tone: 'HAWKISH', note: `Fed text skews hawkish (score ${hawk}:${dove}).` };
  }
  if (dove > hawk && dove >= 2) {
    return { tone: 'DOVISH', note: `Fed text skews dovish (score ${hawk}:${dove}).` };
  }
  return { tone: 'NEUTRAL', note: `Fed text inconclusive (score ${hawk}:${dove}).` };
}