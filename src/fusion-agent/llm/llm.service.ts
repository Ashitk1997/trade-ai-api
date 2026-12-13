import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';

@Injectable()
export class LlmService {
  private readonly logger = new Logger(LlmService.name);
  private geminiCooldownUntil = 0;
  private lastRateLimitLog = 0;

  constructor(private readonly config: ConfigService) {}

  get enabled(): boolean {
    const key = this.config.get<string>('LLM_API_KEY')?.trim();
    const raw = this.config.get<string>('LLM_PROVIDER')?.trim();
    const provider = (raw || (key ? 'gemini' : 'disabled')).toLowerCase();
    return provider === 'gemini' && Boolean(key);
  }

  private onLlmError(e: unknown): void {
    const status = axios.isAxiosError(e) ? e.response?.status : undefined;
    if (status === 429) {
      const pauseMin = Number(this.config.get('LLM_COOLDOWN_MIN') ?? 10);
      this.geminiCooldownUntil = Date.now() + pauseMin * 60 * 1000;
      if (Date.now() - this.lastRateLimitLog > 60_000) {
        this.logger.warn(`Gemini rate limit (429) — LLM paused ~${pauseMin} min. Use fewer Scan/Study or upgrade quota.`);
        this.lastRateLimitLog = Date.now();
      }
      return;
    }
    if (Date.now() - this.lastRateLimitLog > 60_000) {
      this.logger.warn(`Gemini request failed: ${(e as Error).message}`);
      this.lastRateLimitLog = Date.now();
    }
  }

  async generateJson<T>(prompt: string, system?: string): Promise<T | null> {
    if (!this.enabled) return null;
    if (Date.now() < this.geminiCooldownUntil) return null;
    const model = this.config.get<string>('LLM_MODEL') || 'gemini-2.0-flash';
    const key = this.config.get<string>('LLM_API_KEY');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
    const text = system ? `${system}\n\n${prompt}` : prompt;
    try {
      const { data } = await axios.post(
        url,
        {
          contents: [{ parts: [{ text }] }],
          generationConfig: { responseMimeType: 'application/json' },
        },
        { timeout: 60000 },
      );
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!raw) return null;
      return JSON.parse(raw) as T;
    } catch (e) {
      this.onLlmError(e);
      return null;
    }
  }

  async generateText(prompt: string): Promise<string | null> {
    if (!this.enabled) return null;
    if (Date.now() < this.geminiCooldownUntil) return null;
    const model = this.config.get<string>('LLM_MODEL') || 'gemini-2.0-flash';
    const key = this.config.get<string>('LLM_API_KEY');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
    try {
      const { data } = await axios.post(
        url,
        { contents: [{ parts: [{ text: prompt }] }] },
        { timeout: 60000 },
      );
      return data?.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
    } catch (e) {
      this.onLlmError(e);
      return null;
    }
  }
}