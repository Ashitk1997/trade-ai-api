const DEVANAGARI = /[\u0900-\u097F]/;
const ROMAN_MR =
  /\b(ahe|zale|zala|adhic|kele|nahi|trail zala ahe|stop loss ha|price la|pahije|zalyavar)\b/i;

/** Pick Indian TTS locale for phone/browser speech. */
export function resolveTtsLocale(text: string): 'mr-IN' | 'en-IN' {
  const sample = text.trim();
  if (!sample) return 'en-IN';
  if (DEVANAGARI.test(sample)) return 'mr-IN';
  if (ROMAN_MR.test(sample)) return 'mr-IN';
  return 'en-IN';
}