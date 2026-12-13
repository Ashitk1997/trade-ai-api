export type VoiceProsody = {
  rate?: number;
  pitch?: string;
  volume?: string;
};

const RATE_MIN = 0.5;
const RATE_MAX = 1.8;

/** Parse TTS_RATE (e.g. 0.88) — default in voice-synthesis.ts if unset. */
export function readVoiceProsodyFromEnv(env: {
  TTS_RATE?: string;
  TTS_PITCH?: string;
  TTS_VOLUME?: string;
}): VoiceProsody {
  const out: VoiceProsody = {};
  const rateRaw = env.TTS_RATE?.trim();
  if (rateRaw) {
    const rate = Number(rateRaw);
    if (Number.isFinite(rate) && rate >= RATE_MIN && rate <= RATE_MAX) {
      out.rate = rate;
    }
  }
  const pitch = env.TTS_PITCH?.trim();
  if (pitch) out.pitch = pitch;
  const volume = env.TTS_VOLUME?.trim();
  if (volume) out.volume = volume;
  return out;
}