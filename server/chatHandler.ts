import { ThinkingLevel, Type } from '@google/genai';
import {
  GEMINI_CHAT_FALLBACK_MODEL,
  GEMINI_CHAT_MODEL,
  GEMINI_TRANSCRIBE_MODEL,
  GEMINI_TTS_FALLBACK_MODEL,
  GEMINI_TTS_MODEL,
  getGeminiClient,
  isRateLimitError,
  parseRetryDelayMs,
  withGeminiRetry,
} from './geminiClient.ts';
import { getLiveSiteKnowledge } from './siteKnowledge.ts';

export interface ChatSource {
  title: string;
  path: string;
}

export interface ChatHistoryTurn {
  sender: 'user' | 'assistant';
  text: string;
}

export interface ChatReply {
  answer: string;
  sources: ChatSource[];
  booking?: {
    preferredDate: string;
    minDate: string;
  };
  clarification?: boolean;
  keepContext?: boolean;
  navigateTo?: string;
  transcript?: string;
  audioBase64?: string;
  audioMimeType?: string;
  audioFallback?: 'browser';
}

const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/mpeg',
  'audio/mp3',
  'audio/x-m4a',
  'audio/aac',
]);

// Short-lived in-memory caches to keep repeated queries & spoken audio instant and protect quota
const CACHE_TTL_MS = 1000 * 60 * 20;
const chatReplyCache = new Map<string, { expiresAt: number; reply: ChatReply }>();
const ttsAudioCache = new Map<string, { expiresAt: number; audioBase64: string; audioMimeType: string }>();

function pruneCache<T extends { expiresAt: number }>(map: Map<string, T>, maxSize: number) {
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (v.expiresAt <= now) map.delete(k);
  }
  while (map.size > maxSize) {
    const firstKey = map.keys().next().value;
    if (firstKey === undefined) break;
    map.delete(firstKey);
  }
}

function getTodayIstIso(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

function addDaysIso(isoDate: string, days: number): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function formatIndianLongDate(isoDate: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${isoDate}T00:00:00Z`));
}

function parsePreferredDate(text: string, minDate: string): string {
  const lower = text.toLowerCase();

  if (/\bday after tomorrow\b/.test(lower)) {
    return addDaysIso(minDate, 2);
  }
  if (/\btomorrow\b/.test(lower)) {
    return addDaysIso(minDate, 1);
  }
  if (/\btoday\b/.test(lower)) {
    return minDate;
  }

  const isoMatch = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    const candidate = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    if (!Number.isNaN(Date.parse(`${candidate}T00:00:00Z`)) && candidate >= minDate) {
      return candidate;
    }
  }

  const dmyMatch = text.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2})\b/);
  if (dmyMatch) {
    const dd = dmyMatch[1].padStart(2, '0');
    const mm = dmyMatch[2].padStart(2, '0');
    const yyyy = dmyMatch[3];
    const candidate = `${yyyy}-${mm}-${dd}`;
    if (!Number.isNaN(Date.parse(`${candidate}T00:00:00Z`)) && candidate >= minDate) {
      return candidate;
    }
  }

  const months: Record<string, string> = {
    jan: '01', january: '01',
    feb: '02', february: '02',
    mar: '03', march: '03',
    apr: '04', april: '04',
    may: '05',
    jun: '06', june: '06',
    jul: '07', july: '07',
    aug: '08', august: '08',
    sep: '09', sept: '09', september: '09',
    oct: '10', october: '10',
    nov: '11', november: '11',
    dec: '12', december: '12',
  };
  const baseYear = Number(minDate.slice(0, 4));
  const dMonth = lower.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(20\d{2}))?\b/);
  const monthD = lower.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/);
  const matched = dMonth
    ? { day: Number(dMonth[1]), month: months[dMonth[2]], year: dMonth[3] ? Number(dMonth[3]) : baseYear }
    : monthD
      ? { day: Number(monthD[2]), month: months[monthD[1]], year: monthD[3] ? Number(monthD[3]) : baseYear }
      : null;
  if (matched && matched.month && matched.day >= 1 && matched.day <= 31) {
    let candidate = `${matched.year}-${matched.month}-${String(matched.day).padStart(2, '0')}`;
    if (candidate < minDate && !(dMonth?.[3] || monthD?.[3])) {
      candidate = `${matched.year + 1}-${matched.month}-${String(matched.day).padStart(2, '0')}`;
    }
    if (!Number.isNaN(Date.parse(`${candidate}T00:00:00Z`)) && candidate >= minDate) {
      return candidate;
    }
  }

  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const wdMatch = lower.match(/\b(?:next\s+|this\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (wdMatch) {
    const targetDow = weekdays.indexOf(wdMatch[1]);
    const todayDow = new Date(`${minDate}T00:00:00Z`).getUTCDay();
    let delta = (targetDow - todayDow + 7) % 7;
    if (delta === 0) delta = 7;
    return addDaysIso(minDate, delta);
  }

  return '';
}

function referencesExternalWebsite(text: string): boolean {
  const urlMatches = text.match(/(?:https?:\/\/|www\.)[^\s,;)]+/gi) || [];
  for (const raw of urlMatches) {
    try {
      const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      const host = new URL(normalized).hostname.toLowerCase().replace(/^www\./, '');
      if (host && host !== 'nattondigital.com' && !host.endsWith('.nattondigital.com')) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function buildStrictSystemInstruction(contextBlock: string): string {
  return [
    'You are the official Natton Digital Assistant.',
    '',
    'CRITICAL GROUNDING RULES (MUST BE FOLLOWED WITHOUT EXCEPTION):',
    '1. You MUST answer ONLY using facts present inside <website_knowledge> below. Do NOT use external knowledge, do NOT browse or fetch other websites, and do NOT invent facts, prices, statistics, testimonials, or features that are not in <website_knowledge>.',
    '2. If a visitor asks about another website, another company, general world trivia, news, weather, coding help unrelated to Natton Digital, or anything not covered inside <website_knowledge>, politely decline in 1–2 clear sentences: explain that you only answer questions using information from the Natton Digital website, and offer to help with Natton Digital services, products, solutions, free growth tools, blog articles, or booking a consultation.',
    '3. Keep replies concise, warm, conversational, and clear (2–4 plain sentences, no markdown formatting like **bold**, bullet symbols, or raw URLs).',
    '4. For greetings, farewells, or thanks, respond warmly as Natton Digital’s assistant and invite them to ask about Natton Digital.',
    '5. When a visitor asks to book, schedule, or request a consultation, demo, meeting, or callback, set wantsBooking to true and let them know they can share their preferred date, name, and email in the booking form below.',
    '6. Return up to 3 relevant internal paths from <website_knowledge> in sourcePaths (exact paths like "/services/seo-services", "/free-tools", "/blog?article=...", or "/contact"). Leave sourcePaths empty for greetings, farewells, or out-of-scope refusals.',
    '7. Only set navigateTo to an exact internal path from <website_knowledge> if the visitor explicitly asks to open or navigate to a specific page; otherwise set navigateTo to "".',
    '',
    '<website_knowledge>',
    contextBlock,
    '</website_knowledge>',
  ].join('\n');
}

export async function transcribeChatAudio(audioBase64: string, rawMimeType: string): Promise<string> {
  const cleanMime = rawMimeType.split(';')[0].trim().toLowerCase();
  if (!ALLOWED_AUDIO_MIME_TYPES.has(cleanMime)) {
    throw new Error(`Unsupported audio format: ${cleanMime || 'unknown'}`);
  }
  const cleanData = audioBase64.replace(/^data:[^;]+;base64,/i, '').trim();
  if (!cleanData) {
    throw new Error('Empty audio payload.');
  }

  const ai = getGeminiClient('v1beta');
  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_TRANSCRIBE_MODEL,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: cleanMime === 'audio/mp3' ? 'audio/mpeg' : cleanMime,
              data: cleanData,
            },
          },
          {
            text: 'Transcribe the spoken words accurately in plain text. Output only the spoken transcript with no extra commentary.',
          },
        ],
      },
    }),
  );

  return (response.text || '').trim();
}

const ttsModelCooldowns = new Map<string, number>();

export async function synthesizeChatSpeech(
  text: string,
  options?: { allowDuringCooldown?: boolean },
): Promise<{ audioBase64: string; audioMimeType: string } | null> {
  const cleanText = text
    .replace(/[*_`#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1200);

  if (!cleanText) {
    throw new Error('Cannot synthesize empty text.');
  }

  const cached = ttsAudioCache.get(cleanText);
  if (cached && cached.expiresAt > Date.now()) {
    return { audioBase64: cached.audioBase64, audioMimeType: cached.audioMimeType };
  }

  const ai = getGeminiClient('v1beta');
  const ttsModels = [GEMINI_TTS_MODEL, GEMINI_TTS_FALLBACK_MODEL];
  let sawQuotaLimit = false;
  let lastNonQuotaErr: unknown = null;

  for (const model of ttsModels) {
    const cooldownUntil = ttsModelCooldowns.get(model) || 0;
    if (!options?.allowDuringCooldown && Date.now() < cooldownUntil) {
      sawQuotaLimit = true;
      continue;
    }

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanText,
                  speechMetadata: {
                    style: 'Warm, clear, natural business assistant',
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: 'Kore' },
              },
            },
          },
        }),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('TTS request timed out.')), 9000);
        }),
      ]);

      const inlinePart = response.candidates?.[0]?.content?.parts?.find(
        (p) => p.inlineData && typeof p.inlineData.data === 'string' && p.inlineData.data.length > 0,
      );
      const base64Audio = inlinePart?.inlineData?.data;
      if (base64Audio) {
        const result = {
          audioBase64: base64Audio,
          audioMimeType: inlinePart?.inlineData?.mimeType || 'audio/wav',
        };
        pruneCache(ttsAudioCache, 120);
        ttsAudioCache.set(cleanText, { ...result, expiresAt: Date.now() + CACHE_TTL_MS });
        return result;
      }
    } catch (err) {
      if (isRateLimitError(err)) {
        sawQuotaLimit = true;
        ttsModelCooldowns.set(model, Date.now() + parseRetryDelayMs(err));
        continue;
      }
      lastNonQuotaErr = err;
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (msg.includes('timed out') || msg.includes('not_found') || msg.includes('404')) {
        continue;
      }
      throw err;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  if (sawQuotaLimit || !lastNonQuotaErr) {
    return null;
  }
  throw lastNonQuotaErr;
}

function isFatalAuthError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('gemini_api_key is not configured') ||
    msg.includes('api_key_invalid') ||
    msg.includes('permission_denied') ||
    msg.includes('api key not valid') ||
    msg.includes('403')
  );
}

function extractChatJson(rawText: string): {
  answer?: string;
  sourcePaths?: string[];
  wantsBooking?: boolean;
  navigateTo?: string;
} {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === 'object') return direct;
  } catch {
    // Try extracting the first JSON object block if surrounded by commentary
  }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const sliced = JSON.parse(cleaned.slice(start, end + 1));
      if (sliced && typeof sliced === 'object') return sliced;
    } catch {
      // Fall back cleanly to plain answer text
    }
  }
  return { answer: cleaned, sourcePaths: [], wantsBooking: false, navigateTo: '' };
}

async function generateGroundedAgentJson(userPrompt: string, systemInstruction: string): Promise<string> {
  const ai = getGeminiClient('v1beta');
  const schema = {
    type: Type.OBJECT,
    properties: {
      answer: {
        type: Type.STRING,
        description: 'Plain-text grounded answer using ONLY <website_knowledge>. 2 to 4 concise sentences.',
      },
      sourcePaths: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Up to 3 exact internal website paths from <website_knowledge> supporting the answer.',
      },
      wantsBooking: {
        type: Type.BOOLEAN,
        description: 'True if the visitor wants to book or schedule a consultation, demo, call, or meeting.',
      },
      navigateTo: {
        type: Type.STRING,
        description: 'Exact internal path if the visitor explicitly asked to open a page, otherwise empty string.',
      },
    },
    required: ['answer', 'sourcePaths', 'wantsBooking', 'navigateTo'],
  };

  // Primary: gemini-4-hydrogen (recommended for fast general chat & Q&A), failing over to gemini-3.1-flash-lite.
  const modelChain: Array<{ model: string; thinkingLevel: ThinkingLevel }> = [
    { model: GEMINI_CHAT_MODEL, thinkingLevel: ThinkingLevel.LOW },
    { model: GEMINI_CHAT_FALLBACK_MODEL, thinkingLevel: ThinkingLevel.MINIMAL },
  ];

  let lastErr: unknown;
  for (let i = 0; i < modelChain.length; i++) {
    const { model, thinkingLevel } = modelChain[i];
    try {
      const response = await withGeminiRetry(() =>
        ai.models.generateContent({
          model,
          contents: userPrompt,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel },
            responseMimeType: 'application/json',
            responseSchema: schema,
          },
        }),
      );
      const text = (response.text || '').trim();
      if (text) return text;
    } catch (err) {
      lastErr = err;
      if (isFatalAuthError(err)) throw err;
      // Fail over cleanly across models on ANY non-auth error (rate limit, schema, thinkingLevel, transient upstream error)
      continue;
    }
  }

  // Fallback pass without thinkingConfig / responseSchema so schema/thinking incompatibilities cannot break responses.
  const jsonGuidance =
    `${systemInstruction}\n\nRespond ONLY with a valid JSON object matching: {"answer": string, "sourcePaths": string[], "wantsBooking": boolean, "navigateTo": string}.`;
  for (const model of [GEMINI_CHAT_MODEL, GEMINI_CHAT_FALLBACK_MODEL]) {
    try {
      const response = await withGeminiRetry(() =>
        ai.models.generateContent({
          model,
          contents: userPrompt,
          config: {
            systemInstruction: jsonGuidance,
          },
        }),
      );
      const text = (response.text || '').trim();
      if (text) return text;
    } catch (err) {
      lastErr = err;
      if (isFatalAuthError(err)) throw err;
    }
  }

  throw lastErr || new Error('The AI assistant returned an empty response.');
}

export async function handleChatQuestion(params: {
  question: string;
  history?: ChatHistoryTurn[];
  previousQuestion?: string;
  page?: string;
  includeAudio?: boolean;
}): Promise<ChatReply> {
  const q = params.question.trim();
  const wantsAudio = params.includeAudio === true;

  // Strictly block requests asking to fetch or inspect external websites
  if (referencesExternalWebsite(q)) {
    const refusal =
      'I can only answer questions using information from the Natton Digital website, and I cannot fetch or read other websites. If you want to audit an external website, you can try our Website Grader or SEO + AEO Audit on the Free Growth Tools page.';
    const reply: ChatReply = {
      answer: refusal,
      sources: [{ path: '/free-tools', title: 'Free Growth Tools' }],
      clarification: true,
    };
    if (wantsAudio) {
      try {
        const speech = await synthesizeChatSpeech(refusal);
        if (speech) {
          reply.audioBase64 = speech.audioBase64;
          reply.audioMimeType = speech.audioMimeType;
        } else {
          reply.audioFallback = 'browser';
        }
      } catch {
        reply.audioFallback = 'browser';
      }
    }
    return reply;
  }

  const recentQueryText = [q, params.previousQuestion || ''].filter(Boolean).join(' ');
  const { entries, allowedSources, contextBlock } = getLiveSiteKnowledge(recentQueryText, params.page);

  // Check short-lived cache for repeated identical standalone questions
  const normKey = `${entries.length}:${q.toLowerCase().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim()}`;
  const isSimpleStandalone = q.length <= 120 && !(params.history && params.history.length > 4);
  if (isSimpleStandalone) {
    const cached = chatReplyCache.get(normKey);
    if (cached && cached.expiresAt > Date.now()) {
      const cloned: ChatReply = { ...cached.reply };
      if (wantsAudio && !cloned.audioBase64) {
        try {
          const speech = await synthesizeChatSpeech(cloned.answer);
          if (speech) {
            cloned.audioBase64 = speech.audioBase64;
            cloned.audioMimeType = speech.audioMimeType;
            cached.reply.audioBase64 = speech.audioBase64;
            cached.reply.audioMimeType = speech.audioMimeType;
          } else {
            cloned.audioFallback = 'browser';
          }
        } catch {
          cloned.audioFallback = 'browser';
        }
      }
      return cloned;
    }
  }

  const historyLines = (params.history || [])
    .slice(-6)
    .map((h) => `${h.sender === 'user' ? 'Visitor' : 'Assistant'}: ${h.text.slice(0, 400)}`)
    .join('\n');

  const userPrompt = [
    params.page ? `Visitor is currently viewing page: ${params.page}` : '',
    historyLines ? `Recent conversation:\n${historyLines}` : params.previousQuestion ? `Previous visitor question: ${params.previousQuestion}` : '',
    `Current visitor message: ${q}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const rawText = await generateGroundedAgentJson(userPrompt, buildStrictSystemInstruction(contextBlock));
  const parsed = extractChatJson(rawText);

  const answerText = (parsed.answer || '').trim();
  if (!answerText) {
    throw new Error('The AI assistant returned an empty response.');
  }

  // Strictly validate sources against THIS website's allowlist (never allow external URLs)
  const sources: ChatSource[] = [];
  const seenPaths = new Set<string>();
  if (Array.isArray(parsed.sourcePaths)) {
    for (const rawPath of parsed.sourcePaths) {
      const cleanPath = String(rawPath || '').trim();
      if (!cleanPath.startsWith('/') || cleanPath.startsWith('//') || seenPaths.has(cleanPath)) continue;
      const title = allowedSources.get(cleanPath);
      if (title) {
        seenPaths.add(cleanPath);
        sources.push({ path: cleanPath, title });
        if (sources.length >= 3) break;
      }
    }
  }

  const explicitBookingIntent =
    Boolean(parsed.wantsBooking) ||
    /\b(book|schedule|appointment|consultation|consult|demo|meeting|call\s+me|request\s+a\s+call|talk\s+to\s+(sales|team|someone|expert))\b/i.test(
      q,
    );

  let booking: ChatReply['booking'];
  let finalAnswer = answerText;
  if (explicitBookingIntent) {
    const minDate = getTodayIstIso();
    const preferredDate = parsePreferredDate(q, minDate);
    booking = { preferredDate, minDate };
    if (preferredDate && !finalAnswer.includes(formatIndianLongDate(preferredDate))) {
      finalAnswer = `${finalAnswer}\n\nI’ve pre-filled ${formatIndianLongDate(preferredDate)} in the consultation form below.`;
    }
  }

  const candidateNav = String(parsed.navigateTo || '').trim();
  const navigateTo =
    candidateNav && candidateNav.startsWith('/') && !candidateNav.startsWith('//') && allowedSources.has(candidateNav)
      ? candidateNav
      : undefined;

  const reply: ChatReply = {
    answer: finalAnswer,
    sources,
    ...(booking ? { booking } : {}),
    ...(navigateTo ? { navigateTo } : {}),
  };

  if (wantsAudio) {
    try {
      const speech = await synthesizeChatSpeech(finalAnswer);
      if (speech) {
        reply.audioBase64 = speech.audioBase64;
        reply.audioMimeType = speech.audioMimeType;
      } else {
        reply.audioFallback = 'browser';
      }
    } catch {
      reply.audioFallback = 'browser';
    }
  }

  if (isSimpleStandalone && !booking) {
    pruneCache(chatReplyCache, 150);
    chatReplyCache.set(normKey, { expiresAt: Date.now() + CACHE_TTL_MS, reply: { ...reply } });
  }

  return reply;
}
