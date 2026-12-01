import { GoogleGenAI } from '@google/genai';

export const GEMINI_CHAT_MODEL = 'gemini-4-hydrogen';
export const GEMINI_CHAT_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
export const GEMINI_TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
export const GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const GEMINI_TTS_FALLBACK_MODEL = 'gemini-3.8-flash-tts';

export function getGeminiApiKey(): string {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return '';
  }
  return apiKey;
}

export function getGeminiClient(apiVersion = 'v1beta'): GoogleGenAI {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Please set GEMINI_API_KEY in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function isRateLimitError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return msg.includes('resource_exhausted') || msg.includes('429') || msg.includes('quota');
}

export function parseRetryDelayMs(err: unknown): number {
  const raw = err instanceof Error ? err.message : String(err || '');
  const retryMatch = raw.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryMatch) {
    const seconds = Number(retryMatch[1]);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.max(Math.round(seconds * 1000), 15_000), 6 * 60 * 60 * 1000);
    }
  }
  if (/requestsperday|per day limit/i.test(raw)) {
    return 30 * 60 * 1000;
  }
  return 20_000;
}

function isRetryableGeminiError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  if (msg.includes('api_key_invalid') || msg.includes('permission_denied') || msg.includes('gemini_api_key is not configured')) {
    return false;
  }
  return (
    msg.includes('503') ||
    msg.includes('500') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('deadline') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('internal')
  );
}

export async function withGeminiRetry<T>(operation: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isRetryableGeminiError(err)) {
        const delayMs = 450 * attempt * attempt;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export function classifyGeminiError(err: unknown): { status: number; message: string; code: string; reason?: string } {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown AI error');
  const safeReason = raw.replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]').slice(0, 260);
  const lower = safeReason.toLowerCase();
  if (lower.includes('gemini_api_key is not configured')) {
    return {
      status: 503,
      message: 'The AI assistant is not connected yet. Please configure GEMINI_API_KEY in Settings > Secrets.',
      code: 'api_key_missing',
    };
  }
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 502,
      message: 'The AI assistant could not verify its API key. Please check GEMINI_API_KEY in Settings > Secrets.',
      code: 'api_key_invalid',
      reason: safeReason,
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return {
      status: 429,
      message: 'The AI assistant is temporarily busy due to rate limits. Please try again in a moment.',
      code: 'quota_exceeded',
      reason: safeReason,
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 502,
      message: 'The selected AI model is currently unavailable. Please try again shortly.',
      code: 'model_not_found',
      reason: safeReason,
    };
  }
  return {
    status: 502,
    message: 'The AI assistant encountered a temporary issue while responding. Please try again.',
    code: 'ai_upstream_error',
    reason: safeReason,
  };
}
