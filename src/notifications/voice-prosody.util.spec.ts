import { readVoiceProsodyFromEnv } from './voice-prosody.util';

describe('readVoiceProsodyFromEnv', () => {
  it('parses TTS_RATE for priyjit-style pace', () => {
    expect(readVoiceProsodyFromEnv({ TTS_RATE: '1.08' })).toEqual({ rate: 1.08 });
  });

  it('ignores invalid rate', () => {
    expect(readVoiceProsodyFromEnv({ TTS_RATE: '9' })).toEqual({});
  });
});