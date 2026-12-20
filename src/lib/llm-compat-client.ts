/**
 * Multi-Manufacturer LLM HTTP Adapter
 * Supports Anthropic Claude (/v1/messages) and all OpenAI-compatible chat/completions
 * manufacturers (OpenAI, DeepSeek, Groq, Mistral, xAI, OpenRouter, Together, Fireworks,
 * Cerebras, Cohere, Perplexity, Qwen/DashScope, Moonshot, and validated Custom HTTPS).
 */

import {
  getProviderSpec,
  sanitizeLlmModel,
  validateSafeCustomBaseUrl,
  type LlmProviderId,
} from './llm-providers-registry';

export interface CompatChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompatCallOptions {
  providerId: LlmProviderId;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  guidedJson?: Record<string, unknown>;
  timeoutMs?: number;
}

export interface CompatCallResult {
  text: string | null;
  providerId: LlmProviderId;
  label: string;
  model: string;
  latencyMs: number;
  errorClass?: 'auth' | 'rate_limit' | 'network' | 'http' | 'empty' | 'config';
  errorMessage?: string;
}

interface ProviderBreakerState {
  blockedUntil: number;
  strikes: number;
  lastError: string;
}

const BREAKER_SLOT = '__dalekCompatProviderBreakers';
const COOLDOWN_LADDER_MS = [60_000, 3 * 60_000, 10 * 60_000, 20 * 60_000];
const DEFAULT_TIMEOUT_MS = 65_000;

function getBreakers(): Record<string, ProviderBreakerState> {
  const g = globalThis as unknown as { [BREAKER_SLOT]?: Record<string, ProviderBreakerState> };
  if (!g[BREAKER_SLOT]) g[BREAKER_SLOT] = {};
  return g[BREAKER_SLOT]!;
}

function recordBreakerFailure(providerId: LlmProviderId, errorClass: CompatCallResult['errorClass'], msg: string) {
  const map = getBreakers();
  const prev = map[providerId] ?? { blockedUntil: 0, strikes: 0, lastError: '' };
  if (errorClass === 'auth' || errorClass === 'rate_limit' || errorClass === 'network') {
    const idx = Math.min(prev.strikes, COOLDOWN_LADDER_MS.length - 1);
    const delay = errorClass === 'auth' ? 10 * 60_000 : COOLDOWN_LADDER_MS[idx];
    map[providerId] = {
      blockedUntil: Date.now() + delay,
      strikes: prev.strikes + 1,
      lastError: msg.slice(0, 180),
    };
  }
}

function clearBreaker(providerId: LlmProviderId) {
  const map = getBreakers();
  if (map[providerId]) {
    map[providerId] = { blockedUntil: 0, strikes: 0, lastError: '' };
  }
}

export function compatProviderHealthSnapshot() {
  const map = getBreakers();
  const now = Date.now();
  const activeCooldowns: Array<{ provider: string; remainingMs: number; lastError: string }> = [];
  for (const [provider, st] of Object.entries(map)) {
    if (st.blockedUntil > now) {
      activeCooldowns.push({
        provider,
        remainingMs: st.blockedUntil - now,
        lastError: st.lastError,
      });
    }
  }
  return activeCooldowns;
}

export function sanitizeProviderApiKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed) || trimmed.length > 512) return '';
  return trimmed;
}

function resolveEndpointUrl(providerId: LlmProviderId, customBaseUrl?: string): { ok: true; url: string; base: string } | { ok: false; error: string } {
  const spec = getProviderSpec(providerId);
  if (providerId === 'custom') {
    const check = validateSafeCustomBaseUrl(customBaseUrl || '');
    if (!check.ok || !check.normalized) {
      return { ok: false, error: check.error || 'Custom endpoint URL is missing or invalid.' };
    }
    const base = check.normalized;
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    return { ok: true, url, base };
  }

  const base = spec.defaultBaseUrl.replace(/\/+$/, '');
  const url = spec.protocol === 'anthropic' ? `${base}/messages` : `${base}/chat/completions`;
  return { ok: true, url, base };
}

function extractOpenAiText(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const msg = (choices[0] as { message?: unknown })?.message;
  if (!msg || typeof msg !== 'object') return null;
  const content = (msg as { content?: unknown }).content;
  if (typeof content === 'string' && content.trim()) return content;
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
      .filter(Boolean)
      .join('\n');
    return joined.trim() ? joined : null;
  }
  return null;
}

function extractAnthropicText(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const content = (payload as { content?: unknown }).content;
  if (!Array.isArray(content)) return null;
  const joined = content
    .map((block) =>
      block &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
        ? (block as { text: string }).text
        : ''
    )
    .filter(Boolean)
    .join('\n');
  return joined.trim() ? joined : null;
}

export async function callCompatProviderMessages(
  messages: CompatChatMessage[],
  options: CompatCallOptions
): Promise<CompatCallResult> {
  const { providerId, apiKey, maxTokens = 4096, temperature, topP, guidedJson, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const spec = getProviderSpec(providerId);
  const model = sanitizeLlmModel(options.model) || spec.defaultModel;
  const label = `${spec.shortLabel} (${model || 'custom'})`;

  const cleanKey = sanitizeProviderApiKey(apiKey);
  if (!cleanKey) {
    return {
      text: null,
      providerId,
      label: spec.shortLabel,
      model,
      latencyMs: 0,
      errorClass: 'config',
      errorMessage: `No API key configured for ${spec.label}.`,
    };
  }

  if (!model) {
    return {
      text: null,
      providerId,
      label: spec.shortLabel,
      model: '',
      latencyMs: 0,
      errorClass: 'config',
      errorMessage: `No model specified for ${spec.label}.`,
    };
  }

  const breaker = getBreakers()[providerId];
  if (breaker && breaker.blockedUntil > Date.now()) {
    const secs = Math.ceil((breaker.blockedUntil - Date.now()) / 1000);
    return {
      text: null,
      providerId,
      label,
      model,
      latencyMs: 0,
      errorClass: 'rate_limit',
      errorMessage: `${spec.shortLabel} cooldown active (${secs}s remaining).`,
    };
  }

  const resolved = resolveEndpointUrl(providerId, options.baseUrl);
  if (!resolved.ok) {
    return {
      text: null,
      providerId,
      label,
      model,
      latencyMs: 0,
      errorClass: 'config',
      errorMessage: resolved.error,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    let bodyPayload: Record<string, unknown>;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };

    if (spec.protocol === 'anthropic') {
      headers['x-api-key'] = cleanKey;
      headers['anthropic-version'] = '2023-06-01';
      const systemText = messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .filter(Boolean)
        .join('\n\n');
      const convoMessages = messages
        .filter((m) => m.role !== 'system' && m.content.trim())
        .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
      if (convoMessages.length === 0) {
        convoMessages.push({ role: 'user', content: 'Respond.' });
      }
      bodyPayload = {
        model,
        max_tokens: Math.min(8192, Math.max(64, Math.floor(maxTokens))),
        ...(systemText ? { system: systemText } : {}),
        messages: convoMessages,
        ...(typeof temperature === 'number' && Number.isFinite(temperature)
          ? { temperature: Math.min(1, Math.max(0, temperature)) }
          : {}),
      };
    } else {
      headers.Authorization = `Bearer ${cleanKey}`;
      if (providerId === 'openrouter') {
        headers['HTTP-Referer'] = 'https://ai.studio';
        headers['X-Title'] = 'Dalek Caan Code Evolution Engine';
      }
      bodyPayload = {
        model,
        messages,
        max_tokens: Math.min(8192, Math.max(64, Math.floor(maxTokens))),
        ...(typeof temperature === 'number' && Number.isFinite(temperature)
          ? { temperature: Math.min(1.5, Math.max(0, temperature)) }
          : {}),
        ...(typeof topP === 'number' && Number.isFinite(topP)
          ? { top_p: Math.min(1, Math.max(0.05, topP)) }
          : {}),
      };
      if (guidedJson && spec.supportsGuidedJson && providerId !== 'openai') {
        bodyPayload.response_format = { type: 'json_object' };
      } else if (guidedJson && providerId === 'openai' && !/^o\d/i.test(model)) {
        bodyPayload.response_format = { type: 'json_object' };
      }
      if (/^o\d/i.test(model) && providerId === 'openai') {
        delete bodyPayload.max_tokens;
        delete bodyPayload.temperature;
        delete bodyPayload.top_p;
        bodyPayload.max_completion_tokens = Math.min(8192, Math.max(64, Math.floor(maxTokens)));
      }
    }

    const res = await fetch(resolved.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
      signal: controller.signal,
      redirect: providerId === 'custom' ? 'error' : 'follow',
    });

    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      const snippet = errBody.replace(/\s+/g, ' ').trim().slice(0, 200);
      const errorClass: CompatCallResult['errorClass'] =
        res.status === 401 || res.status === 403
          ? 'auth'
          : res.status === 429
            ? 'rate_limit'
            : 'http';
      const msg = `HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`;
      recordBreakerFailure(providerId, errorClass, msg);
      return { text: null, providerId, label, model, latencyMs, errorClass, errorMessage: msg };
    }

    const json = await res.json().catch(() => null);
    const text = spec.protocol === 'anthropic' ? extractAnthropicText(json) : extractOpenAiText(json);
    if (!text) {
      return {
        text: null,
        providerId,
        label,
        model,
        latencyMs,
        errorClass: 'empty',
        errorMessage: `${spec.shortLabel} returned empty response.`,
      };
    }

    clearBreaker(providerId);
    return { text, providerId, label, model, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const msg = err instanceof Error ? err.message : String(err);
    recordBreakerFailure(providerId, 'network', msg);
    return {
      text: null,
      providerId,
      label,
      model,
      latencyMs,
      errorClass: 'network',
      errorMessage: msg.slice(0, 200),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyCompatProviderConnection(options: {
  providerId: LlmProviderId;
  apiKey: string;
  model?: string;
  baseUrl?: string;
}): Promise<{ ok: boolean; model: string; message: string }> {
  const spec = getProviderSpec(options.providerId);
  const model = sanitizeLlmModel(options.model) || spec.defaultModel;
  const res = await callCompatProviderMessages(
    [{ role: 'user', content: 'Reply with OK' }],
    {
      providerId: options.providerId,
      apiKey: options.apiKey,
      model,
      baseUrl: options.baseUrl,
      maxTokens: 64,
      temperature: 0,
      timeoutMs: 18_000,
    }
  );

  if (res.text) {
    return {
      ok: true,
      model: res.model,
      message: `${spec.label} connected using ${res.model} (${res.latencyMs}ms).`,
    };
  }
  return {
    ok: false,
    model: res.model,
    message: `${spec.label} test failed: ${res.errorMessage || 'No response.'}`,
  };
}
