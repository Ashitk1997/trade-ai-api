import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { VoiceProsody } from './voice-prosody.util';

const nodeRequire = createRequire(__filename);
const bundledFfmpeg = nodeRequire('ffmpeg-static') as string | null;

/**
 * Marathi + English push voice — same stack as intraday alert project:
 * in-process `msedge-tts`, optional `python -m edge_tts` fallback.
 */

const execFileAsync = promisify(execFile);

export const DEFAULT_TTS_VOICE = 'mr-IN-AarohiNeural';
export const DEFAULT_TTS_FALLBACK_VOICE = 'en-IN-NeerjaNeural';
/** Default alert pace — slower Roman Marathi (override with TTS_RATE). */
export const DEFAULT_TTS_RATE = 0.88;

export type TtsEngineMode = 'node' | 'python' | 'node-only';

export type CommandRunner = (file: string, args: readonly string[]) => Promise<void>;

export type SynthesizeOptions = {
  engine?: TtsEngineMode;
  pythonCommand?: string;
  run?: CommandRunner;
  onNodeFailure?: (error: unknown) => void;
};

async function defaultRun(file: string, args: readonly string[]): Promise<void> {
  await execFileAsync(file, args as string[], {
    timeout: 45_000,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  });
}

function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'stderr' in error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === 'string' && stderr.trim()) return stderr.trim();
    if (Buffer.isBuffer(stderr) && stderr.length > 0) return stderr.toString('utf8').trim();
  }
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  return String(error);
}

function isMissingPython(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

function isVoiceUnavailable(error: unknown): boolean {
  return /invalid voice|voice .+ not found|not a valid voice/i.test(errorText(error));
}

function ttsFailureMessage(voice: string, error: unknown): string {
  if (isMissingPython(error)) {
    return (
      'Edge TTS could not start. Python is not on PATH. ' +
      'Install Python, then run: python -m pip install edge-tts'
    );
  }
  if (isVoiceUnavailable(error)) {
    return (
      `Edge TTS voice "${voice}" is unavailable. ` +
      'Set TTS_VOICE to a voice from: python -m edge_tts --list-voices'
    );
  }
  return `Edge TTS failed for voice "${voice}": ${errorText(error)}`;
}

function mergeProsody(prosody?: VoiceProsody): VoiceProsody {
  const rate = prosody?.rate ?? DEFAULT_TTS_RATE;
  const out: VoiceProsody = { rate };
  if (prosody?.pitch) out.pitch = prosody.pitch;
  if (prosody?.volume) out.volume = prosody.volume;
  return out;
}

/** msedge-tts rate 1.0 = normal; edge-tts CLI uses percent delta vs 1.0. */
function rateToEdgeTtsPercent(rate: number): string {
  const pct = Math.round((rate - 1) * 100);
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct}%`;
}

interface MsEdgeTtsLike {
  setMetadata(voice: string, format: string): Promise<void>;
  toStream(input: string, prosody?: VoiceProsody): { audioStream: NodeJS.ReadableStream };
  close(): void;
}

async function synthesizeSpeechMp3Node(
  speech: string,
  voice: string,
  prosody?: VoiceProsody,
): Promise<Buffer> {
  const mod = (await import('msedge-tts')) as unknown as {
    MsEdgeTTS?: new () => MsEdgeTtsLike;
    default?: { MsEdgeTTS: new () => MsEdgeTtsLike };
  };
  const Ctor = mod.MsEdgeTTS ?? mod.default?.MsEdgeTTS;
  if (!Ctor) {
    throw new Error('msedge-tts is not installed');
  }
  const tts = new Ctor();
  const prosodyOpts = mergeProsody(prosody);
  try {
    await tts.setMetadata(voice, 'audio-24khz-48kbitrate-mono-mp3');
    const { audioStream } = tts.toStream(speech, prosodyOpts);
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Node Edge TTS timed out')), 25_000);
      audioStream.on('data', (chunk: Buffer) => chunks.push(chunk));
      audioStream.on('end', () => {
        clearTimeout(timer);
        resolve();
      });
      audioStream.on('error', (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    const mp3 = Buffer.concat(chunks);
    if (mp3.length === 0) throw new Error('Node Edge TTS returned empty audio');
    return mp3;
  } finally {
    try {
      tts.close();
    } catch {
      /* ignore */
    }
  }
}

async function synthesizeSpeechMp3Python(
  speech: string,
  voice: string,
  fallbackVoice: string,
  prosody: VoiceProsody | undefined,
  pythonCommand: string,
  run: CommandRunner,
): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'tradeai-tts-'));
  const textPath = join(dir, 'speech.txt');
  const mp3Path = join(dir, 'alert.mp3');
  const rateArg = rateToEdgeTtsPercent(prosody?.rate ?? DEFAULT_TTS_RATE);

  try {
    await writeFile(textPath, speech, 'utf8');
    const argsFor = (selectedVoice: string) => {
      const args = [
        '-m',
        'edge_tts',
        '--voice',
        selectedVoice,
        `--rate=${rateArg}`,
        '--file',
        textPath,
        '--write-media',
        mp3Path,
      ] as string[];
      const pitch = prosody?.pitch?.trim();
      const volume = prosody?.volume?.trim();
      if (pitch) args.push(`--pitch=${pitch}`);
      if (volume) args.push(`--volume=${volume}`);
      return args;
    };

    const attempt = async (selectedVoice: string) => run(pythonCommand, argsFor(selectedVoice));

    try {
      await attempt(voice);
    } catch (error) {
      if (!isVoiceUnavailable(error) || fallbackVoice === voice) {
        throw new Error(ttsFailureMessage(voice, error));
      }
      try {
        await attempt(fallbackVoice);
      } catch (fallbackError) {
        throw new Error(
          `${ttsFailureMessage(voice, error)} Fallback voice "${fallbackVoice}" also failed: ${errorText(fallbackError)}`,
        );
      }
    }

    return await readFile(mp3Path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function synthesizeWithEngine(
  speech: string,
  voice: string,
  fallbackVoice: string,
  prosody: VoiceProsody | undefined,
  options?: SynthesizeOptions,
): Promise<Buffer> {
  const engine = options?.engine ?? 'node';
  const python = options?.pythonCommand?.trim() || 'python';
  const run = options?.run ?? defaultRun;

  if (engine === 'python') {
    return synthesizeSpeechMp3Python(speech, voice, fallbackVoice, prosody, python, run);
  }

  if (engine === 'node' || engine === 'node-only') {
    try {
      return await synthesizeSpeechMp3Node(speech, voice, prosody);
    } catch (error) {
      options?.onNodeFailure?.(error);
      if (engine === 'node-only') throw error;
    }
  }

  return synthesizeSpeechMp3Python(speech, voice, fallbackVoice, prosody, python, run);
}

export async function synthesizeSpeechMp3(
  speech: string,
  voice = DEFAULT_TTS_VOICE,
  prosody?: VoiceProsody,
  options?: SynthesizeOptions,
): Promise<Buffer> {
  const fb = DEFAULT_TTS_FALLBACK_VOICE;
  return synthesizeWithEngine(speech, voice, fb, prosody, options);
}

export async function synthesizeSpeechMp3WithFallback(
  speech: string,
  voice?: string,
  fallback?: string,
  prosody?: VoiceProsody,
  options?: SynthesizeOptions,
): Promise<Buffer> {
  const primary = voice?.trim() || DEFAULT_TTS_VOICE;
  const fb = fallback?.trim() || DEFAULT_TTS_FALLBACK_VOICE;
  try {
    return await synthesizeWithEngine(speech, primary, fb, prosody, options);
  } catch (error) {
    if (primary === fb) throw error;
    return synthesizeWithEngine(speech, fb, fb, prosody, options);
  }
}

/** Intraday-compatible options shape (speech + engine + voices). */
export async function synthesizeSpeechMp3Options(options: {
  speech: string;
  voice?: string;
  fallbackVoice?: string;
  pythonCommand?: string;
  engine?: TtsEngineMode;
  prosody?: VoiceProsody;
  onNodeFailure?: (error: unknown) => void;
}): Promise<Buffer> {
  return synthesizeSpeechMp3WithFallback(
    options.speech,
    options.voice,
    options.fallbackVoice,
    options.prosody,
    {
      engine: options.engine,
      pythonCommand: options.pythonCommand,
      onNodeFailure: options.onNodeFailure,
    },
  );
}

/** Telegram `sendVoice` — Opus inside OGG (same as intraday). */
export async function mp3ToOpusOgg(
  mp3: Buffer,
  options?: { ffmpegPath?: string | null; run?: CommandRunner },
): Promise<Buffer> {
  const ffmpegPath = options?.ffmpegPath === undefined ? bundledFfmpeg : options.ffmpegPath;
  if (!ffmpegPath) {
    throw new Error('ffmpeg binary missing — reinstall ffmpeg-static.');
  }

  const run = options?.run ?? defaultRun;
  const dir = await mkdtemp(join(tmpdir(), 'tradeai-voice-'));
  const mp3Path = join(dir, 'alert.mp3');
  const oggPath = join(dir, 'alert.ogg');

  try {
    await writeFile(mp3Path, mp3);
    await run(ffmpegPath, [
      '-y',
      '-i',
      mp3Path,
      '-vn',
      '-c:a',
      'libopus',
      '-b:a',
      '32k',
      '-application',
      'voip',
      oggPath,
    ]);
    return await readFile(oggPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}