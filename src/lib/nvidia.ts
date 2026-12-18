/**
 * V1 NVIDIA NIM Direct Provider
 * Ported from craighckby-stack/V1 with:
 * - Process-wide (globalThis) circuit breakers & dead-model 10m cooldown + 60s probe
 * - OpenAI-compatible NVIDIA Integrate endpoint
 * - Retry-After awareness, EOL body pattern detection, transient 502/503/504 jittered retries
 * - Automatic 400 fallback for strict temperature/top_p or guided_json checkpoints
 */

import { loadVaultSecrets } from './v1/token-vault';
import { isNetworkErrorText, noteNetworkFailure, noteNetworkSuccess } from './v1/net-status';

export const NVIDIA_CHAT_URL: string = 'https://integrate.api.nvidia.com/v1/chat/completions';
export const DEFAULT_NVIDIA_MODEL: string = 'poolside/laguna-xs-2.1';

export const KNOWN_EOL_NVIDIA_MODELS: ReadonlySet<string> = new Set([
  'nvidia/nemotron-3.5-bolt-e4b',
  'meta/llama-3.3-70b-instruct',
  'nvidia/llama-3.3-nemotron-super-49b-v1.5',
  'qwen/qwen2.5-coder-32b-instruct',
  'meta/llama-3.1-70b-instruct',
  'meta/llama-3.1-8b-instruct',
]);

export const NVIDIA_FALLBACK_MODELS = [
  'poolside/laguna-xs-2.1',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
  'mistralai/mistral-large-4-1t-a52b',
  'minimaxai/minimax-m3.1-flash',
  'z-ai/glm-5.3-flash',
  'nvidia/nemotron-3-ultra-550b-a55b',
  'stepfun-ai/step-5-preview',
] as const;

const PLACEHOLDER_NVIDIA_KEY_RE = /^(?:__[A-Za-z0-9_.-]{4,}__|MY_NVIDIA_API_KEY|YOUR_NVIDIA_API_KEY|YOUR_API_KEY|NVIDIA_API_KEY|CHANGEME|REPLACE_ME|PLACEHOLDER)$/i;

export function sanitizeNvidiaApiKey(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || PLACEHOLDER_NVIDIA_KEY_RE.test(trimmed)) {
    return '';
  }
  return trimmed;
}

export type NvidiaErrorClass = 'ok' | 'auth' | 'model-not-found' | 'quota' | 'transient' | 'network' | 'bad-request';

export interface NvidiaCallOptions {
  apiKey?: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  timeoutMs?: number;
  guidedJson?: Record<string, unknown>;
}

export interface NvidiaCallResult {
  text: string | null;
  model: string;
  errorClass: NvidiaErrorClass;
  statusCode?: number;
  errorMessage?: string;
  latencyMs: number;
}

const DEAD_MODEL_COOLDOWN_MS = 10 * 60 * 1000;
const DEAD_MODEL_PROBE_MS = 60 * 1000;
const QUOTA_CIRCUIT_BREAKER_MS = 15 * 1000;
const MAX_COOLDOWN_MS = 10 * 60 * 1000;

interface NvidiaCooldownEntry {
  until: number;
  lastProbe: number;
  reason: NvidiaErrorClass;
}

interface NvidiaSharedState {
  modelCooldowns: Map<string, NvidiaCooldownEntry>;
}

const NVIDIA_SHARED_SLOT = '__darlekNvidiaDirectShared';

function getShared(): NvidiaSharedState {
  const g = globalThis as unknown as { [NVIDIA_SHARED_SLOT]?: NvidiaSharedState };
  if (!g[NVIDIA_SHARED_SLOT]) {
    g[NVIDIA_SHARED_SLOT] = {
      modelCooldowns: new Map<string, NvidiaCooldownEntry>(),
    };
  }
  return g[NVIDIA_SHARED_SLOT]!;
}

/** Evaluates getDefaultNvidiaKey cleanly within nvidia.ts. */
export function getDefaultNvidiaKey(): string {
  const vaulted = sanitizeNvidiaApiKey(loadVaultSecrets().nvidia);
  return vaulted || sanitizeNvidiaApiKey(process.env.NVIDIA_API_KEY);
}

export function getDefaultNvidiaModel(): string {
  const vaultedModel = loadVaultSecrets().nvidiaModel?.trim();
  const envModel = (process.env.NVIDIA_MODEL || '').trim();
  const candidate = vaultedModel || envModel;
  if (candidate && !KNOWN_EOL_NVIDIA_MODELS.has(candidate)) {
    return candidate;
  }
  return DEFAULT_NVIDIA_MODEL;
}

export function getNvidiaModelChain(preferredModel?: string): string[] {
  const seen = new Set<string>();
  const chain: string[] = [];
  const tryAdd = (m?: string, allowEol = false) => {
    const clean = (m || '').trim();
    if (!clean || seen.has(clean)) return;
    if (!allowEol && KNOWN_EOL_NVIDIA_MODELS.has(clean)) return;
    seen.add(clean);
    chain.push(clean);
  };
  tryAdd(preferredModel, true);
  tryAdd(getDefaultNvidiaModel());
  for (const m of NVIDIA_FALLBACK_MODELS) {
    tryAdd(m);
  }
  return chain;
}

function classifyResponseError(status: number, bodyText = ''): NvidiaErrorClass {
  if (status === 401 || status === 403) return 'auth';
  if (
    status === 404 ||
    status === 410 ||
    /degraded function|cannot be invoked|end of life|no longer available|model .* not found|is deprecated|does not exist/i.test(
      bodyText
    )
  ) {
    return 'model-not-found';
  }
  if (status === 429) return 'quota';
  if (status === 502 || status === 503 || status === 504 || /overloaded/i.test(bodyText)) return 'transient';
  return 'bad-request';
}

function parseRetryAfterMs(retryHeader: string | null, defaultMs: number): number {
  if (!retryHeader) return defaultMs;
  const numeric = Number(retryHeader.trim());
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(MAX_COOLDOWN_MS, Math.max(5_000, numeric * 1000));
  }
  const dateMs = Date.parse(retryHeader);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(MAX_COOLDOWN_MS, Math.max(5_000, delta));
  }
  return defaultMs;
}

function isModelBlocked(model: string, now = Date.now()): { blocked: boolean; reason?: NvidiaErrorClass } {
  const cooldowns = getShared().modelCooldowns;
  const entry = cooldowns.get(model);
  if (!entry) return { blocked: false };
  if (now >= entry.until) {
    cooldowns.delete(model);
    return { blocked: false };
  }
  if (entry.reason === 'model-not-found' && now - entry.lastProbe >= DEAD_MODEL_PROBE_MS) {
    entry.lastProbe = now;
    return { blocked: false };
  }
  return { blocked: true, reason: entry.reason };
}

function markModelCooldown(
  model: string,
  errorClass: NvidiaErrorClass,
  retryAfterHeader: string | null = null,
  now = Date.now()
): void {
  const cooldowns = getShared().modelCooldowns;
  if (errorClass === 'model-not-found') {
    cooldowns.set(model, { until: now + DEAD_MODEL_COOLDOWN_MS, lastProbe: now, reason: errorClass });
  } else if (errorClass === 'quota' || errorClass === 'transient') {
    const duration = parseRetryAfterMs(retryAfterHeader, QUOTA_CIRCUIT_BREAKER_MS);
    cooldowns.set(model, { until: now + duration, lastProbe: now, reason: errorClass });
  }
}

export function nvidiaHealthSnapshot(): {
  configured: boolean;
  defaultModel: string;
  activeCooldowns: Array<{ model: string; reason: NvidiaErrorClass; remainingMs: number }>;
} {
  const now = Date.now();
  const cooldowns = getShared().modelCooldowns;
  const activeCooldowns: Array<{ model: string; reason: NvidiaErrorClass; remainingMs: number }> = [];
  for (const [model, entry] of cooldowns.entries()) {
    if (entry.until > now) {
      activeCooldowns.push({
        model,
        reason: entry.reason,
        remainingMs: entry.until - now,
      });
    } else {
      cooldowns.delete(model);
    }
  }
  return {
    configured: Boolean(getDefaultNvidiaKey()),
    defaultModel: getDefaultNvidiaModel(),
    activeCooldowns,
  };
}

export async function callNvidiaMessages(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  options: NvidiaCallOptions = {}
): Promise<NvidiaCallResult> {
  const start = Date.now();
  const apiKey = sanitizeNvidiaApiKey(options.apiKey) || getDefaultNvidiaKey();
  const primaryModel = (options.model || getDefaultNvidiaModel()).trim();
  const modelChain = getNvidiaModelChain(options.model);

  if (process.env.NVIDIA_DISABLED === 'true') {
    return {
      text: null,
      model: primaryModel,
      errorClass: 'bad-request',
      errorMessage: 'NVIDIA disabled via NVIDIA_DISABLED=true.',
      latencyMs: 0,
    };
  }

  if (!apiKey) {
    return {
      text: null,
      model: primaryModel,
      errorClass: 'auth',
      errorMessage: 'No NVIDIA API key configured.',
      latencyMs: 0,
    };
  }

  const maxAttempts = 2;
  const timeoutMs = options.timeoutMs ?? 38_000;
  const totalBudgetMs = Math.max(timeoutMs, 85_000);
  let lastErrorClass: NvidiaErrorClass = 'network';
  let lastStatusCode: number | undefined;
  let lastErrorMessage = 'Exhausted NVIDIA model chain.';
  let lastModel = primaryModel;

  for (const model of modelChain) {
    const elapsed = Date.now() - start;
    if (elapsed >= totalBudgetMs) {
      break;
    }
    const remainingBudgetMs = totalBudgetMs - elapsed;
    const effectiveCallTimeoutMs = Math.max(8_000, Math.min(timeoutMs, remainingBudgetMs));

    lastModel = model;
    const blockCheck = isModelBlocked(model);
    if (blockCheck.blocked) {
      lastErrorClass = blockCheck.reason || 'quota';
      lastErrorMessage = `NVIDIA model "${model}" in cooldown (${blockCheck.reason}).`;
      continue;
    }

    let effectiveOptions: NvidiaCallOptions = { ...options };
    let moveToNextModel = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), effectiveCallTimeoutMs);

      try {
        const effectiveTemp =
          typeof effectiveOptions.temperature === 'number' && Number.isFinite(effectiveOptions.temperature)
            ? Math.min(2, Math.max(0, effectiveOptions.temperature))
            : 0.4;
        const payload: Record<string, unknown> = {
          model,
          messages,
          max_tokens: effectiveOptions.maxTokens ?? 4096,
          temperature: effectiveTemp,
          ...(typeof effectiveOptions.topP === 'number' && Number.isFinite(effectiveOptions.topP)
            ? { top_p: Math.min(1, Math.max(0.05, effectiveOptions.topP)) }
            : {}),
        };
        if (effectiveOptions.guidedJson) {
          payload.response_format = { type: 'json_object' };
          if (process.env.NVIDIA_USE_NVEXT === 'true') {
            payload.nvext = { guided_json: effectiveOptions.guidedJson };
          }
        }

        const res = await fetch(NVIDIA_CHAT_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (res.ok) {
          getShared().modelCooldowns.delete(model);
          noteNetworkSuccess('nvidia');
          const data = (await res.json()) as {
            choices?: Array<{ message?: { content?: string | null; reasoning_content?: string | null } }>;
          };
          const msgObj = data?.choices?.[0]?.message;
          const directContent = msgObj?.content?.trim() || '';
          const reasoning = msgObj?.reasoning_content?.trim() || '';
          const structuredReasoning =
            !directContent && (/```[\s\S]*```/.test(reasoning) || /\{[\s\S]*\}/.test(reasoning))
              ? reasoning
              : '';
          const content = directContent || structuredReasoning || null;
          if (!content) {
            lastErrorClass = 'transient';
            lastErrorMessage = `NVIDIA model "${model}" exhausted tokens inside reasoning without final output.`;
            moveToNextModel = true;
            break;
          }
          return {
            text: content,
            model,
            errorClass: 'ok',
            statusCode: res.status,
            latencyMs: Date.now() - start,
          };
        }

        const errBody = await res.text().catch(() => '');
        const errClass = classifyResponseError(res.status, errBody);
        const errSnippet = errBody.slice(0, 240);
        lastErrorClass = errClass;
        lastStatusCode = res.status;
        lastErrorMessage = errSnippet || `HTTP ${res.status}`;

        // Strict NIM checkpoints may reject temperature > 1.0, top_p, response_format, or nvext.guided_json
        if (res.status === 400 && attempt === 1) {
          const badTemp = effectiveTemp > 1.0 && /temperature|top_p/i.test(errBody);
          const badGuided =
            Boolean(effectiveOptions.guidedJson) &&
            /nvext|guided_json|response_format|json_object|extra_forbidden|additional/i.test(errBody);
          if (badTemp || badGuided) {
            effectiveOptions = {
              ...effectiveOptions,
              ...(badTemp ? { temperature: 0.85, topP: undefined } : {}),
              ...(badGuided ? { guidedJson: undefined } : {}),
            };
            options.guidedJson = undefined;
            continue;
          }
        }

        if (errClass === 'auth') {
          return {
            text: null,
            model,
            errorClass: 'auth',
            statusCode: res.status,
            errorMessage: lastErrorMessage,
            latencyMs: Date.now() - start,
          };
        }

        if (errClass === 'quota' || errClass === 'model-not-found') {
          markModelCooldown(model, errClass, res.headers.get('retry-after'));
          moveToNextModel = true;
          break;
        }

        if (errClass === 'transient' && attempt < maxAttempts) {
          const jitter = 400 + Math.floor(Math.random() * 400);
          await new Promise((r) => setTimeout(r, jitter));
          continue;
        }

        if (errClass === 'transient') {
          markModelCooldown(model, errClass, res.headers.get('retry-after'));
          moveToNextModel = true;
          break;
        }

        return {
          text: null,
          model,
          errorClass: errClass,
          statusCode: res.status,
          errorMessage: lastErrorMessage,
          latencyMs: Date.now() - start,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isTimeoutAbort =
          (err instanceof Error && err.name === 'AbortError') || /aborted|timeout/i.test(msg);
        lastErrorClass = 'network';
        lastErrorMessage = msg.slice(0, 240);
        if (isTimeoutAbort) {
          // Do not burn another 38s retrying a model that already timed out
          moveToNextModel = true;
          break;
        }
        if (attempt < maxAttempts) {
          const jitter = 400 + Math.floor(Math.random() * 400);
          await new Promise((r) => setTimeout(r, jitter));
          continue;
        }
        if (isNetworkErrorText(msg)) {
          noteNetworkFailure('nvidia', msg);
        }
        moveToNextModel = true;
      } finally {
        clearTimeout(timer);
      }
    }

    if (!moveToNextModel) {
      break;
    }
  }

  return {
    text: null,
    model: lastModel,
    errorClass: lastErrorClass,
    ...(lastStatusCode !== undefined ? { statusCode: lastStatusCode } : {}),
    errorMessage: lastErrorMessage,
    latencyMs: Date.now() - start,
  };
}

export async function callNvidia(
  systemPrompt: string,
  userPrompt: string,
  options: NvidiaCallOptions = {}
): Promise<NvidiaCallResult> {
  return callNvidiaMessages(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    options
  );
}

export async function verifyNvidiaKey(apiKey: string, model?: string): Promise<{ ok: boolean; model: string; message: string }> {
  const effectiveModel = (model || getDefaultNvidiaModel()).trim();
  const res = await callNvidia(
    'Connectivity verification.',
    'Reply with the single word CONNECTED.',
    {
      apiKey,
      model: effectiveModel,
      maxTokens: 128,
      temperature: 0.1,
      timeoutMs: 15000,
    }
  );
  if (res.text) {
    return {
      ok: true,
      model: res.model,
      message: `NVIDIA NIM connected (${res.model}).`,
    };
  }
  return {
    ok: false,
    model: res.model,
    message: res.errorMessage ? `NVIDIA error (${res.errorClass}): ${res.errorMessage}` : `NVIDIA returned empty response (${res.errorClass}).`,
  };
}
