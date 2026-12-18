/**
 * DARLEK CAAN — Gemini API Utility (@google/genai SDK)
 *
 * Uses active Gemini 4 / 3.5-lite models via the official @google/genai SDK with:
 * - Process-wide (globalThis) serialized concurrency queue & per-model circuit breakers
 * - Strict Gemini 4 sampling parameter guard (omits deprecated temperature/topP on gemini-4-*)
 * - OpenAI/NVIDIA guided_json -> Gemini Type responseSchema translator for structured fallback
 * - Retry-After / retryDelay parsing, 400 parameter-strip retry, geoblock cooldown + 60s probe
 * - Per-call timeout ceiling and network circuit-breaker integration
 */

import crypto from 'crypto';
import {
  GoogleGenAI,
  Type,
  type GenerateContentConfig,
  type Schema,
} from '@google/genai';
import { isNetworkErrorText, noteNetworkFailure, noteNetworkSuccess } from './v1/net-status';

const PLACEHOLDER_API_KEY_RE = /^(?:__[A-Za-z0-9_.-]{4,}__|MY_GEMINI_API_KEY|YOUR_GEMINI_API_KEY|YOUR_API_KEY|GEMINI_API_KEY|CHANGEME|REPLACE_ME|PLACEHOLDER)$/i;

export function sanitizeGeminiApiKey(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || PLACEHOLDER_API_KEY_RE.test(trimmed)) {
    return '';
  }
  return trimmed;
}

export const GEMINI_MODEL_CANDIDATES = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
] as const;

const DEPRECATED_GEMINI_MODELS = new Set<string>([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
]);

const VALID_GEMINI_MODEL_RE = /^gemini-[a-z0-9.-]{2,64}$/i;

const GEMINI_CALL_TIMEOUT_MS = 60_000;
const CIRCUIT_BREAKER_COOLDOWN_MS = 15_000;
const CIRCUIT_BREAKER_COOLDOWN_MAX_MS = 10 * 60 * 1000;
const GEOBLOCK_COOLDOWN_MS = 10 * 60 * 1000;
const GEOBLOCK_PROBE_MS = 60_000;

const AUTH_FAILURE_COOLDOWN_MS = 5 * 60 * 1000;

interface AuthFailureEntry {
  until: number;
  message: string;
}

interface GeminiSharedState {
  modelCircuitBreakers: Map<string, number>;
  authFailures: Map<string, AuthFailureEntry>;
  geoblockUntil: number;
  lastGeoblockProbeAt: number;
  activeCount: number;
  queue: Array<() => void>;
}

const GEMINI_SHARED_SLOT = '__darlekGeminiDirectShared';

function getShared(): GeminiSharedState {
  const g = globalThis as unknown as { [GEMINI_SHARED_SLOT]?: GeminiSharedState };
  if (!g[GEMINI_SHARED_SLOT]) {
    g[GEMINI_SHARED_SLOT] = {
      modelCircuitBreakers: new Map<string, number>(),
      authFailures: new Map<string, AuthFailureEntry>(),
      geoblockUntil: 0,
      lastGeoblockProbeAt: 0,
      activeCount: 0,
      queue: [],
    };
  }
  if (!g[GEMINI_SHARED_SLOT]!.authFailures) {
    g[GEMINI_SHARED_SLOT]!.authFailures = new Map<string, AuthFailureEntry>();
  }
  return g[GEMINI_SHARED_SLOT]!;
}

function keyDigest(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 16);
}

async function acquireSlot(): Promise<void> {
  const s = getShared();
  if (s.activeCount < 1) {
    s.activeCount += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    s.queue.push(resolve);
  });
}

function releaseSlot(): void {
  const s = getShared();
  s.activeCount = Math.max(0, s.activeCount - 1);
  if (s.queue.length > 0) {
    s.activeCount += 1;
    const next = s.queue.shift();
    if (next) {
      setTimeout(next, 200);
    }
  }
}

export function getGeminiModelChain(preferredModel?: string): string[] {
  const seen = new Set<string>();
  const chain: string[] = [];
  const envPreferred = (process.env.GEMINI_MODEL || '').trim();

  const tryAdd = (candidate: string | undefined) => {
    const clean = (candidate || '').trim();
    if (!clean || !VALID_GEMINI_MODEL_RE.test(clean)) return;
    if (DEPRECATED_GEMINI_MODELS.has(clean.toLowerCase())) return;
    if (!seen.has(clean)) {
      seen.add(clean);
      chain.push(clean);
    }
  };

  tryAdd(preferredModel);
  tryAdd(envPreferred);
  for (const m of GEMINI_MODEL_CANDIDATES) {
    tryAdd(m);
  }
  return chain;
}

function supportsSamplingParams(model: string): boolean {
  // Gemini 4 models reject deprecated sampling parameters (temperature, topP, topK, candidateCount)
  return !model.startsWith('gemini-4-');
}

function breakerClear(model: string, now = Date.now()): boolean {
  const breakers = getShared().modelCircuitBreakers;
  const until = breakers.get(model);
  if (!until) return true;
  if (now >= until) {
    breakers.delete(model);
    return true;
  }
  return false;
}

function parseRetryDelayMs(errMsg: string): number {
  const secMatch = errMsg.match(/retry\s*(?:in|after)?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*s\b/i);
  if (secMatch) {
    const ms = Math.ceil(parseFloat(secMatch[1]) * 1000);
    if (Number.isFinite(ms) && ms > 0) {
      return Math.min(CIRCUIT_BREAKER_COOLDOWN_MAX_MS, Math.max(5_000, ms));
    }
  }
  const msMatch = errMsg.match(/retryDelay["']?\s*[:=]\s*["']?(\d+)ms/i);
  if (msMatch) {
    const ms = parseInt(msMatch[1], 10);
    if (Number.isFinite(ms) && ms > 0) {
      return Math.min(CIRCUIT_BREAKER_COOLDOWN_MAX_MS, Math.max(5_000, ms));
    }
  }
  return CIRCUIT_BREAKER_COOLDOWN_MS;
}

function tripBreaker(model: string, durationMs = CIRCUIT_BREAKER_COOLDOWN_MS): void {
  const clamped = Math.min(CIRCUIT_BREAKER_COOLDOWN_MAX_MS, Math.max(5_000, durationMs));
  getShared().modelCircuitBreakers.set(model, Date.now() + clamped);
}

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

type GeminiErrorKind =
  | 'auth'
  | 'geoblock'
  | 'quota'
  | 'not-found'
  | 'bad-sampling'
  | 'bad-schema'
  | 'transient'
  | 'other';

function classifyGeminiError(err: unknown): { kind: GeminiErrorKind; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();

  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthenticated')
  ) {
    return { kind: 'auth', message: msg };
  }

  if (
    lower.includes('location is not supported') ||
    lower.includes('failed_precondition')
  ) {
    return { kind: 'geoblock', message: msg };
  }

  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return { kind: 'quota', message: msg };
  }

  if (lower.includes('404') || lower.includes('not_found')) {
    return { kind: 'not-found', message: msg };
  }

  if (
    (lower.includes('400') || lower.includes('invalid_argument')) &&
    (lower.includes('responseschema') ||
      lower.includes('response_schema') ||
      lower.includes('schema'))
  ) {
    return { kind: 'bad-schema', message: msg };
  }

  if (
    (lower.includes('400') || lower.includes('invalid_argument')) &&
    (lower.includes('temperature') ||
      lower.includes('top_p') ||
      lower.includes('topp') ||
      lower.includes('sampling') ||
      lower.includes('not supported') ||
      lower.includes('unknown name'))
  ) {
    return { kind: 'bad-sampling', message: msg };
  }

  if (
    lower.includes('500') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('overloaded') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('network') ||
    lower.includes('fetch failed') ||
    lower.includes('econnreset')
  ) {
    return { kind: 'transient', message: msg };
  }

  return { kind: 'other', message: msg };
}

/**
 * Translates a standard JSON Schema (such as NVIDIA `guided_json`) into a `@google/genai` Schema.
 */
export function jsonSchemaToGeminiSchema(raw: unknown): Schema | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const node = raw as Record<string, unknown>;
  const rawType = typeof node.type === 'string' ? node.type.toUpperCase() : '';

  const typeMap: Record<string, Type> = {
    STRING: Type.STRING,
    NUMBER: Type.NUMBER,
    INTEGER: Type.INTEGER,
    BOOLEAN: Type.BOOLEAN,
    ARRAY: Type.ARRAY,
    OBJECT: Type.OBJECT,
  };

  const mappedType = typeMap[rawType];
  if (!mappedType) return undefined;

  const schema: Schema = { type: mappedType };

  if (typeof node.description === 'string' && node.description.trim()) {
    schema.description = node.description.trim();
  }

  if (Array.isArray(node.enum)) {
    const strEnum = node.enum.filter((v): v is string => typeof v === 'string');
    if (strEnum.length > 0 && mappedType === Type.STRING) {
      schema.enum = strEnum;
    }
  }

  if (mappedType === Type.ARRAY && node.items) {
    const itemSchema = jsonSchemaToGeminiSchema(node.items);
    if (itemSchema) {
      schema.items = itemSchema;
    }
  }

  if (mappedType === Type.OBJECT) {
    const rawProps = node.properties;
    if (rawProps && typeof rawProps === 'object') {
      const convertedProps: Record<string, Schema> = {};
      for (const [key, val] of Object.entries(rawProps as Record<string, unknown>)) {
        const sub = jsonSchemaToGeminiSchema(val);
        if (sub) {
          convertedProps[key] = sub;
        }
      }
      // Gemini Type.OBJECT cannot be empty
      if (Object.keys(convertedProps).length === 0) {
        return undefined;
      }
      schema.properties = convertedProps;
    } else {
      return undefined;
    }

    if (Array.isArray(node.required)) {
      const req = node.required.filter((r): r is string => typeof r === 'string');
      if (req.length > 0) {
        schema.required = req;
      }
    }
  }

  return schema;
}

export interface GeminiCallOptions {
  model?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  responseMimeType?: string;
  responseSchema?: Schema;
  guidedJson?: Record<string, unknown>;
  timeoutMs?: number;
  bypassAuthCache?: boolean;
}

export interface GeminiDetailedResult {
  text: string | null;
  model: string | null;
  latencyMs: number;
  errors: string[];
  geoblocked?: boolean;
  authError?: boolean;
}

function buildConfig(
  model: string,
  systemInstruction: string,
  options: GeminiCallOptions | undefined,
  stripSampling: boolean,
  stripSchema: boolean
): GenerateContentConfig {
  const allowSampling = !stripSampling && supportsSamplingParams(model);
  const convertedSchema =
    !stripSchema
      ? options?.responseSchema || (options?.guidedJson ? jsonSchemaToGeminiSchema(options.guidedJson) : undefined)
      : undefined;
  const responseMimeType =
    options?.responseMimeType || (options?.guidedJson || convertedSchema ? 'application/json' : undefined);

  return {
    systemInstruction,
    ...(allowSampling && typeof options?.temperature === 'number' && Number.isFinite(options.temperature)
      ? { temperature: Math.min(2, Math.max(0, options.temperature)) }
      : {}),
    ...(allowSampling && typeof options?.topP === 'number' && Number.isFinite(options.topP)
      ? { topP: Math.min(1, Math.max(0.05, options.topP)) }
      : {}),
    ...(options?.maxTokens ? { maxOutputTokens: options.maxTokens } : {}),
    ...(responseMimeType ? { responseMimeType } : {}),
    ...(convertedSchema ? { responseSchema: convertedSchema } : {}),
  };
}

async function generateWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Gemini request timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function geminiHealthSnapshot(): {
  models: string[];
  activeBreakers: Array<{ model: string; remainingMs: number }>;
  geoblocked: boolean;
  geoblockRemainingMs: number;
  authError: boolean;
} {
  const now = Date.now();
  const s = getShared();
  const activeBreakers: Array<{ model: string; remainingMs: number }> = [];
  for (const [model, until] of s.modelCircuitBreakers.entries()) {
    if (until > now) {
      activeBreakers.push({ model, remainingMs: until - now });
    } else {
      s.modelCircuitBreakers.delete(model);
    }
  }
  for (const [digest, entry] of s.authFailures.entries()) {
    if (entry.until <= now) {
      s.authFailures.delete(digest);
    }
  }
  const envKey = sanitizeGeminiApiKey(process.env.GEMINI_API_KEY);
  const authError = envKey ? s.authFailures.has(keyDigest(envKey)) : false;
  const geoblockRemainingMs = s.geoblockUntil > now ? s.geoblockUntil - now : 0;
  return {
    models: getGeminiModelChain(),
    activeBreakers,
    geoblocked: geoblockRemainingMs > 0,
    geoblockRemainingMs,
    authError,
  };
}

async function generateWithFallbackDetailed(
  apiKey: string,
  systemInstruction: string,
  contents: string | Array<{ role: string; parts: Array<{ text: string }> }>,
  options?: GeminiCallOptions,
  maxRetries = 2
): Promise<GeminiDetailedResult> {
  const start = Date.now();
  const s = getShared();
  const now = Date.now();
  const digest = keyDigest(apiKey);
  if (!options?.bypassAuthCache) {
    const cachedAuth = s.authFailures.get(digest);
    if (cachedAuth && cachedAuth.until > now) {
      return {
        text: null,
        model: null,
        latencyMs: 0,
        errors: [cachedAuth.message],
        authError: true,
      };
    }
    if (cachedAuth) {
      s.authFailures.delete(digest);
    }
  }
  if (s.geoblockUntil > now && now - s.lastGeoblockProbeAt < GEOBLOCK_PROBE_MS) {
    return {
      text: null,
      model: null,
      latencyMs: Date.now() - start,
      errors: ['Geoblock error: location is not supported (cooldown active)'],
      geoblocked: true,
    };
  }
  if (s.geoblockUntil > now) {
    s.lastGeoblockProbeAt = now;
  }

  await acquireSlot();
  try {
    const ai = createGeminiClient(apiKey);
    const errors: string[] = [];
    const timeoutMs = options?.timeoutMs ?? GEMINI_CALL_TIMEOUT_MS;
    const candidates = getGeminiModelChain(options?.model);

    for (const model of candidates) {
      if (!breakerClear(model)) {
        errors.push(`${model}: circuit breaker active`);
        continue;
      }

      let attempt = 0;
      let stripSampling = !supportsSamplingParams(model);
      let stripSchema = false;

      while (attempt <= maxRetries) {
        try {
          const config = buildConfig(model, systemInstruction, options, stripSampling, stripSchema);
          const response = await generateWithTimeout(
            ai.models.generateContent({
              model,
              contents,
              config,
            }),
            timeoutMs
          );

          const text = response.text;
          if (text) {
            s.modelCircuitBreakers.delete(model);
            s.authFailures.delete(digest);
            s.geoblockUntil = 0;
            noteNetworkSuccess('gemini');
            return {
              text,
              model,
              latencyMs: Date.now() - start,
              errors,
            };
          }
          errors.push(`${model}: returned empty response`);
          break;
        } catch (err) {
          const classified = classifyGeminiError(err);

          if (classified.kind === 'auth') {
            const authMsg = 'Gemini API key rejected (401/403). Check GEMINI_API_KEY in Settings > Secrets.';
            s.authFailures.set(digest, {
              until: Date.now() + AUTH_FAILURE_COOLDOWN_MS,
              message: authMsg,
            });
            return {
              text: null,
              model,
              latencyMs: Date.now() - start,
              errors: [...errors, `${model}: ${authMsg}`],
              authError: true,
            };
          }
          if (classified.kind === 'geoblock') {
            s.geoblockUntil = Date.now() + GEOBLOCK_COOLDOWN_MS;
            s.lastGeoblockProbeAt = Date.now();
            return {
              text: null,
              model,
              latencyMs: Date.now() - start,
              errors: [...errors, 'Geoblock error: location is not supported'],
              geoblocked: true,
            };
          }

          if (classified.kind === 'bad-sampling' && !stripSampling) {
            stripSampling = true;
            attempt += 1;
            continue;
          }

          if (classified.kind === 'bad-schema' && !stripSchema) {
            stripSchema = true;
            attempt += 1;
            continue;
          }

          errors.push(`${model}: ${classified.message.slice(0, 160)}`);

          if (classified.kind === 'quota') {
            tripBreaker(model, parseRetryDelayMs(classified.message));
            break;
          }

          if (classified.kind === 'not-found') {
            tripBreaker(model, CIRCUIT_BREAKER_COOLDOWN_MAX_MS);
            break;
          }

          if (classified.kind === 'transient') {
            if (isNetworkErrorText(classified.message)) {
              noteNetworkFailure('gemini', classified.message);
            }
            if (attempt < maxRetries) {
              attempt += 1;
              const delay = Math.pow(2.0, attempt) * 600 + Math.random() * 250;
              await new Promise((resolve) => setTimeout(resolve, delay));
              continue;
            }
            tripBreaker(model, CIRCUIT_BREAKER_COOLDOWN_MS);
            break;
          }

          break;
        }
      }
    }

    return {
      text: null,
      model: null,
      latencyMs: Date.now() - start,
      errors,
    };
  } finally {
    releaseSlot();
  }
}

export async function callGeminiDetailed(
  systemInstruction: string,
  userPrompt: string,
  apiKey: string,
  options?: GeminiCallOptions
): Promise<GeminiDetailedResult> {
  const effectiveKey = sanitizeGeminiApiKey(apiKey) || sanitizeGeminiApiKey(process.env.GEMINI_API_KEY);
  if (!effectiveKey) {
    return { text: null, model: null, latencyMs: 0, errors: ['No Gemini API key configured.'] };
  }
  return generateWithFallbackDetailed(effectiveKey, systemInstruction, userPrompt, options);
}

export async function callGeminiMultiTurnDetailed(
  systemInstruction: string,
  contents: Array<{ role: string; parts: Array<{ text: string }> }>,
  apiKey: string,
  options?: GeminiCallOptions
): Promise<GeminiDetailedResult> {
  const collapsed: Array<{ role: string; parts: Array<{ text: string }> }> = [];
  for (const c of contents) {
    const role = c.role === 'model' || c.role === 'assistant' ? 'model' : 'user';
    const validParts = (c.parts || []).filter((p) => typeof p?.text === 'string' && p.text.trim().length > 0);
    if (validParts.length === 0) continue;
    const prev = collapsed[collapsed.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...validParts);
    } else {
      collapsed.push({ role, parts: [...validParts] });
    }
  }
  if (collapsed.length === 0) {
    return { text: null, model: null, latencyMs: 0, errors: ['Empty multi-turn conversation contents.'] };
  }
  const effectiveKey = sanitizeGeminiApiKey(apiKey) || sanitizeGeminiApiKey(process.env.GEMINI_API_KEY);
  if (!effectiveKey) {
    return { text: null, model: null, latencyMs: 0, errors: ['No Gemini API key configured.'] };
  }
  return generateWithFallbackDetailed(effectiveKey, systemInstruction, collapsed, options);
}

export async function callGemini(
  systemInstruction: string,
  userPrompt: string,
  apiKey: string,
  options?: GeminiCallOptions
): Promise<string | null> {
  const res = await callGeminiDetailed(systemInstruction, userPrompt, apiKey, options);
  if (res.geoblocked) {
    throw new Error('Geoblock error: location is not supported');
  }
  if (res.authError) {
    throw new Error(res.errors[0] || 'Gemini auth error');
  }
  if (!res.text && res.errors.length > 0) {
    throw new Error(res.errors[res.errors.length - 1]);
  }
  return res.text;
}

export async function callGeminiMultiTurn(
  systemInstruction: string,
  contents: Array<{ role: string; parts: Array<{ text: string }> }>,
  apiKey: string,
  options?: GeminiCallOptions
): Promise<string | null> {
  const res = await callGeminiMultiTurnDetailed(systemInstruction, contents, apiKey, options);
  if (res.geoblocked) {
    throw new Error('Geoblock error: location is not supported');
  }
  if (res.authError) {
    throw new Error(res.errors[0] || 'Gemini auth error');
  }
  if (!res.text && res.errors.length > 0) {
    throw new Error(res.errors[res.errors.length - 1]);
  }
  return res.text;
}

export async function verifyGeminiConnection(
  apiKey?: string
): Promise<{ ok: boolean; model: string | null; message: string; geoblocked?: boolean }> {
  const effectiveKey = sanitizeGeminiApiKey(apiKey) || sanitizeGeminiApiKey(process.env.GEMINI_API_KEY);
  if (!effectiveKey) {
    return {
      ok: false,
      model: null,
      message: 'No valid Gemini API key configured. Set GEMINI_API_KEY in Settings > Secrets.',
    };
  }

  const res = await generateWithFallbackDetailed(
    effectiveKey,
    'System connectivity verification.',
    'Reply with the single word CONNECTED.',
    { maxTokens: 16, temperature: 0.1, timeoutMs: 12000, bypassAuthCache: true }
  );

  if (res.text) {
    return {
      ok: true,
      model: res.model,
      message: `Gemini connected (${res.model || 'active model'}).`,
    };
  }
  if (res.geoblocked) {
    return {
      ok: false,
      model: res.model,
      geoblocked: true,
      message: 'Gemini geoblocked in this region.',
    };
  }
  if (res.authError) {
    return {
      ok: false,
      model: res.model,
      message: 'Gemini API key rejected (401/403). Check GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  return {
    ok: false,
    model: res.model,
    message: res.errors[0] ? `Gemini error: ${res.errors[0].slice(0, 200)}` : 'Gemini returned empty response.',
  };
}
