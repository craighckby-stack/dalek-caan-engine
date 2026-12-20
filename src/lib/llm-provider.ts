/**
 * DALEK CAAN v3.1 — Unified LLM Provider
 *
 * NVIDIA NIM (primary when key configured) -> Gemini API -> SDK -> Dalek Brain (local, zero-network)
 *
 * Enhancements ported from craighckby-stack/V1 `agent-llm.ts`:
 * - Process-wide (globalThis) Z.AI SDK singleton cache with 401 rotation invalidation
 * - Hard call timeout around SDK completions
 * - Multi-turn Gemini chat history preservation (fixes dropped history bug in callLlmChat)
 * - Clean fenced code extraction helper for LLM fallbacks
 */

import fs from 'fs';
import path from 'path';
import ZAI from 'z-ai-web-dev-sdk';
import {
  callGeminiDetailed,
  callGeminiMultiTurnDetailed,
  geminiHealthSnapshot,
  sanitizeGeminiApiKey,
} from './gemini';
import {
  callNvidia,
  callNvidiaMessages,
  getDefaultNvidiaKey,
  getDefaultNvidiaModel,
  sanitizeNvidiaApiKey,
} from './nvidia';
import { dalekBrainAnalyze, dalekBrainChat, dalekBrainMultiTurn } from './dalek-brain';
import {
  loadVaultSecrets,
  resolveEnvCustomBaseUrl,
  resolveEnvProviderKey,
} from './v1/token-vault';
import {
  EXTRA_LLM_PROVIDER_SPECS,
  normalizeLlmProviderId,
  sanitizeLlmModel,
  validateSafeCustomBaseUrl,
  type LlmProviderId,
} from './llm-providers-registry';
import {
  callCompatProviderMessages,
  compatProviderHealthSnapshot,
  sanitizeProviderApiKey,
  type CompatChatMessage,
} from './llm-compat-client';

type ZAIType = Awaited<ReturnType<typeof ZAI.create>>;

interface LlmGateState {
  zaiPromise: Promise<ZAIType> | null;
  sdkBlockedUntil: number;
  sdkStrikes: number;
}

const LLM_GATE_SLOT = '__dalekLlmGateState';
const SDK_CALL_TIMEOUT_MS = 90_000;
const SDK_COOLDOWN_LADDER_MS: number[] = [2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];

function gateState(): LlmGateState {
  const g = globalThis as unknown as { [LLM_GATE_SLOT]?: LlmGateState };
  if (!g[LLM_GATE_SLOT]) {
    g[LLM_GATE_SLOT] = {
      zaiPromise: null,
      sdkBlockedUntil: 0,
      sdkStrikes: 0,
    };
  }
  return g[LLM_GATE_SLOT]!;
}

async function getZai(): Promise<ZAIType> {
  const gs = gateState();
  if (!gs.zaiPromise) {
    gs.zaiPromise = ZAI.create().catch((err) => {
      gateState().zaiPromise = null;
      throw err;
    });
  }
  return gs.zaiPromise;
}

function hasSdkConfig(): boolean {
  const sdkConfigEnv = (process.env.Z_AI_CONFIG || process.env.ZAI_CONFIG || '').trim();
  if (sdkConfigEnv) return true;
  const cwd = process.cwd();
  return (
    fs.existsSync(path.join(cwd, '.z-ai-config')) ||
    Boolean(process.env.HOME && fs.existsSync(path.join(process.env.HOME, '.z-ai-config')))
  );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface LlmOptions {
  systemPrompt: string;
  userPrompt: string;
  geminiApiKey?: string;
  geminiModel?: string;
  nvidiaApiKey?: string;
  nvidiaModel?: string;
  primaryProvider?: LlmProviderId;
  providerKeys?: Partial<Record<LlmProviderId, string>>;
  providerModels?: Partial<Record<LlmProviderId, string>>;
  customBaseUrl?: string;
  preferProvider?: 'nvidia' | 'gemini';
  guidedJson?: Record<string, unknown>;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  skipFallback?: boolean;
}

export interface LlmResult {
  text: string | null;
  provider: string;
  model?: string;
  latencyMs?: number;
  isFallback?: boolean;
  fallbackFrom?: string;
  errors?: string[];
}

export interface ExtractedLlmKeys {
  geminiApiKey: string;
  geminiModel: string;
  nvidiaApiKey: string;
  nvidiaModel: string;
  primaryProvider?: LlmProviderId;
  providerKeys: Partial<Record<LlmProviderId, string>>;
  providerModels: Partial<Record<LlmProviderId, string>>;
  customBaseUrl?: string;
}

export function extractLlmKeys(apiKeys: unknown): ExtractedLlmKeys {
  const keysObj = apiKeys && typeof apiKeys === 'object' ? (apiKeys as Record<string, unknown>) : {};
  const vault = loadVaultSecrets();

  const incomingKeys =
    keysObj.providerKeys && typeof keysObj.providerKeys === 'object' && !Array.isArray(keysObj.providerKeys)
      ? (keysObj.providerKeys as Record<string, unknown>)
      : {};
  const incomingModels =
    keysObj.providerModels && typeof keysObj.providerModels === 'object' && !Array.isArray(keysObj.providerModels)
      ? (keysObj.providerModels as Record<string, unknown>)
      : {};

  const geminiApiKey =
    sanitizeGeminiApiKey(keysObj.gemini) ||
    sanitizeGeminiApiKey(incomingKeys.gemini) ||
    sanitizeGeminiApiKey(vault.gemini) ||
    sanitizeGeminiApiKey(vault.providerKeys?.gemini) ||
    sanitizeGeminiApiKey(process.env.GEMINI_API_KEY);
  const geminiModel =
    sanitizeLlmModel(keysObj.geminiModel) ||
    sanitizeLlmModel(incomingModels.gemini) ||
    sanitizeLlmModel(vault.providerModels?.gemini) ||
    (process.env.GEMINI_MODEL || '').trim();
  const nvidiaApiKey =
    sanitizeNvidiaApiKey(keysObj.nvidia) ||
    sanitizeNvidiaApiKey(incomingKeys.nvidia) ||
    sanitizeNvidiaApiKey(vault.nvidia) ||
    sanitizeNvidiaApiKey(vault.providerKeys?.nvidia) ||
    getDefaultNvidiaKey();
  const nvidiaModel =
    sanitizeLlmModel(keysObj.nvidiaModel) ||
    sanitizeLlmModel(incomingModels.nvidia) ||
    vault.nvidiaModel ||
    vault.providerModels?.nvidia ||
    getDefaultNvidiaModel();

  const providerKeys: Partial<Record<LlmProviderId, string>> = {};
  const providerModels: Partial<Record<LlmProviderId, string>> = {};

  if (nvidiaApiKey) providerKeys.nvidia = nvidiaApiKey;
  if (nvidiaModel) providerModels.nvidia = nvidiaModel;
  if (geminiApiKey) providerKeys.gemini = geminiApiKey;
  if (geminiModel) providerModels.gemini = geminiModel;

  for (const spec of EXTRA_LLM_PROVIDER_SPECS) {
    const k =
      sanitizeProviderApiKey(incomingKeys[spec.id]) ||
      sanitizeProviderApiKey(vault.providerKeys?.[spec.id]) ||
      resolveEnvProviderKey(spec.id);
    if (k) providerKeys[spec.id] = k;

    const m =
      sanitizeLlmModel(incomingModels[spec.id]) ||
      sanitizeLlmModel(vault.providerModels?.[spec.id]) ||
      spec.defaultModel;
    if (m) providerModels[spec.id] = m;
  }

  const rawCustomUrl =
    typeof keysObj.customBaseUrl === 'string' && keysObj.customBaseUrl.trim()
      ? keysObj.customBaseUrl.trim()
      : vault.customBaseUrl || resolveEnvCustomBaseUrl();
  const urlCheck = rawCustomUrl ? validateSafeCustomBaseUrl(rawCustomUrl) : { ok: false, normalized: undefined };
  const customBaseUrl = urlCheck.ok && urlCheck.normalized ? urlCheck.normalized : undefined;

  const primaryProvider =
    normalizeLlmProviderId(keysObj.primaryProvider) || vault.primaryProvider;

  return {
    geminiApiKey,
    geminiModel,
    nvidiaApiKey,
    nvidiaModel,
    primaryProvider,
    providerKeys,
    providerModels,
    customBaseUrl,
  };
}

function getOrderedCompatProviders(
  extracted: ExtractedLlmKeys,
  explicitPrimary?: LlmProviderId,
  extraKeys?: Partial<Record<LlmProviderId, string>>,
  extraModels?: Partial<Record<LlmProviderId, string>>,
  extraCustomUrl?: string
): Array<{ id: LlmProviderId; apiKey: string; model?: string; baseUrl?: string }> {
  const mergedKeys: Partial<Record<LlmProviderId, string>> = { ...extracted.providerKeys };
  if (extraKeys) {
    for (const [k, v] of Object.entries(extraKeys)) {
      const id = normalizeLlmProviderId(k);
      const clean = sanitizeProviderApiKey(v);
      if (id && clean) mergedKeys[id] = clean;
    }
  }
  const mergedModels: Partial<Record<LlmProviderId, string>> = { ...extracted.providerModels };
  if (extraModels) {
    for (const [k, v] of Object.entries(extraModels)) {
      const id = normalizeLlmProviderId(k);
      const clean = sanitizeLlmModel(v);
      if (id && clean) mergedModels[id] = clean;
    }
  }
  const customUrl = extraCustomUrl
    ? (validateSafeCustomBaseUrl(extraCustomUrl).normalized ?? extracted.customBaseUrl)
    : extracted.customBaseUrl;

  const primary = explicitPrimary || extracted.primaryProvider;
  const ids = EXTRA_LLM_PROVIDER_SPECS.map((s) => s.id).filter((id) => Boolean(mergedKeys[id]));
  if (primary && ids.includes(primary)) {
    ids.sort((a, b) => (a === primary ? -1 : b === primary ? 1 : 0));
  }

  return ids
    .filter((id) => (id === 'custom' ? Boolean(customUrl && mergedModels.custom) : true))
    .map((id) => ({
      id,
      apiKey: mergedKeys[id]!,
      model: mergedModels[id],
      baseUrl: id === 'custom' ? customUrl : undefined,
    }));
}

export function hasExternalLlmConfigured(apiKeys?: unknown): boolean {
  const extracted = extractLlmKeys(apiKeys);
  if (extracted.geminiApiKey || extracted.nvidiaApiKey) {
    return true;
  }
  if (getOrderedCompatProviders(extracted).length > 0) {
    return true;
  }
  return hasSdkConfig();
}

export function llmProviderHealthSnapshot() {
  const gs = gateState();
  const now = Date.now();
  const extracted = extractLlmKeys(undefined);
  const configuredManufacturers = Object.keys(extracted.providerKeys) as LlmProviderId[];
  return {
    gemini: geminiHealthSnapshot(),
    compatCooldowns: compatProviderHealthSnapshot(),
    configuredManufacturers,
    primaryProvider: extracted.primaryProvider || (extracted.nvidiaApiKey ? 'nvidia' : extracted.geminiApiKey ? 'gemini' : configuredManufacturers[0]),
    sdkConfigured: hasSdkConfig(),
    sdkCooldownRemainingMs: gs.sdkBlockedUntil > now ? gs.sdkBlockedUntil - now : 0,
    sdkStrikes: gs.sdkStrikes,
  };
}

/**
 * Extracts the primary fenced code block from a prose/markdown LLM reply if present,
 * stripping reasoning tags first and preferring the largest block when multiple appear.
 */
export function extractCodeBlock(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<reasoning\b[^>]*>[\s\S]*?<\/reasoning>/gi, '')
    .trim();
  const matches = Array.from(
    cleaned.matchAll(/```(?:[a-z0-9_.+-]+)?[ \t]*\r?\n([\s\S]*?)\r?\n?```/gi)
  );
  if (matches.length === 0) return null;
  let best = '';
  for (const m of matches) {
    const candidate = (m[1] || '').trim();
    if (candidate.length > best.length) {
      best = candidate;
    }
  }
  return best.length > 0 ? best : null;
}

async function callNvidiaPrimary(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
  model?: string,
  maxTokens?: number,
  temperature?: number,
  guidedJson?: Record<string, unknown>,
  topP?: number
): Promise<LlmResult> {
  const res = await callNvidia(systemPrompt, userPrompt, {
    apiKey,
    model,
    maxTokens: maxTokens ?? 8192,
    temperature: temperature ?? 0.5,
    topP,
    guidedJson,
  });

  if (res.text) {
    return {
      text: res.text,
      provider: `NVIDIA (${res.model})`,
      model: res.model,
      latencyMs: res.latencyMs,
    };
  }

  const errMsg = res.errorMessage ? `NVIDIA (${res.model}) [${res.errorClass}]: ${res.errorMessage}` : '';
  if (errMsg) {
    console.warn(`[LLM] ${errMsg} — falling back.`);
  }
  return {
    text: null,
    provider: 'NVIDIA',
    model: res.model,
    latencyMs: res.latencyMs,
    errors: errMsg ? [errMsg] : [],
  };
}

async function callGeminiPrimary(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
  options?: {
    model?: string;
    maxTokens?: number;
    temperature?: number;
    topP?: number;
    guidedJson?: Record<string, unknown>;
    fallbackFrom?: string;
  }
): Promise<LlmResult> {
  const res = await callGeminiDetailed(systemPrompt, userPrompt, apiKey, {
    model: options?.model,
    maxTokens: options?.maxTokens ?? 8192,
    temperature: options?.temperature ?? 0.6,
    topP: options?.topP,
    guidedJson: options?.guidedJson,
  });

  if (res.text) {
    const label = res.model ? `Gemini (${res.model})` : 'Gemini';
    return {
      text: res.text,
      provider: options?.fallbackFrom ? `${label} [fallback from ${options.fallbackFrom}]` : label,
      model: res.model || undefined,
      latencyMs: res.latencyMs,
      ...(options?.fallbackFrom ? { fallbackFrom: options.fallbackFrom } : {}),
    };
  }

  if (res.geoblocked) {
    console.warn('[LLM] Gemini geoblocked — falling back.');
  } else if (res.authError) {
    // Auth error details propagate cleanly via LlmResult.errors without raw 401 console spam
  } else if (res.errors.some((e) => e.includes('429') || e.toLowerCase().includes('quota'))) {
    console.warn('[LLM] Gemini quota limit reached (429) — falling back.');
  } else if (res.errors.length > 0) {
    console.warn('[LLM] Gemini warning:', res.errors[res.errors.length - 1]);
  }

  return {
    text: null,
    provider: res.model ? `Gemini (${res.model})` : 'Gemini',
    model: res.model || undefined,
    latencyMs: res.latencyMs,
    errors: res.errors.length > 0 ? res.errors.map((e) => `Gemini: ${e.slice(0, 160)}`) : ['Gemini returned empty text'],
  };
}

async function callSDKMessages(
  messages: Array<{ role: 'system' | 'assistant' | 'user'; content: string }>,
  maxTokens?: number,
  temperature?: number,
  topP?: number
): Promise<LlmResult> {
  if (!hasSdkConfig()) {
    return { text: null, provider: 'SDK', latencyMs: 0 };
  }

  const gs = gateState();
  const now = Date.now();
  if (gs.sdkBlockedUntil > now) {
    return {
      text: null,
      provider: 'SDK',
      latencyMs: 0,
      errors: [`SDK 429 cooldown (${Math.ceil((gs.sdkBlockedUntil - now) / 1000)}s remaining)`],
    };
  }

  const start = Date.now();
  try {
    const zai = await getZai();
    const completion = await withTimeout(
      zai.chat.completions.create({
        messages,
        max_tokens: maxTokens,
        ...(typeof temperature === 'number' ? { temperature: Math.min(1.5, Math.max(0, temperature)) } : {}),
        ...(typeof topP === 'number' ? { top_p: topP } : {}),
        thinking: { type: 'disabled' },
      }),
      SDK_CALL_TIMEOUT_MS,
      'SDK completion'
    );
    const text = completion.choices?.[0]?.message?.content || null;
    if (text) {
      gs.sdkStrikes = 0;
      gs.sdkBlockedUntil = 0;
    }
    return { text, provider: 'SDK', latencyMs: Date.now() - start };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/401|unauthorized|token|expired/i.test(msg)) {
      gs.zaiPromise = null;
    }
    if (/429|rate limit|quota/i.test(msg)) {
      const idx = Math.min(gs.sdkStrikes, SDK_COOLDOWN_LADDER_MS.length - 1);
      gs.sdkBlockedUntil = Date.now() + SDK_COOLDOWN_LADDER_MS[idx];
      gs.sdkStrikes += 1;
    }
    if (msg.includes('Configuration file not found') || msg.includes('.z-ai-config')) {
      console.warn('[LLM] SDK config not found — falling back to offline Dalek Brain.');
    } else {
      console.warn('[LLM] SDK warning:', msg);
    }
    return { text: null, provider: 'SDK', latencyMs: Date.now() - start, errors: [`SDK: ${msg.slice(0, 160)}`] };
  }
}

async function callSDK(
  systemPrompt: string,
  userPrompt: string,
  maxTokens?: number,
  temperature?: number,
  topP?: number
): Promise<LlmResult> {
  return callSDKMessages(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    maxTokens,
    temperature,
    topP
  );
}

async function callSDKMultiTurn(
  systemPrompt: string,
  contents: Array<{ role: string; parts: Array<{ text: string }> }>,
  maxTokens?: number,
  temperature?: number,
  topP?: number
): Promise<LlmResult> {
  const sdkMessages: Array<{ role: 'system' | 'assistant' | 'user'; content: string }> = [
    { role: 'system', content: systemPrompt },
  ];
  for (const item of contents) {
    const text = item.parts?.map((p) => p.text).filter(Boolean).join('\n') || '';
    if (!text) continue;
    const role: 'assistant' | 'user' =
      item.role === 'model' || item.role === 'assistant' ? 'assistant' : 'user';
    sdkMessages.push({ role, content: text });
  }
  return callSDKMessages(sdkMessages, maxTokens, temperature, topP);
}

export async function callLlm(options: LlmOptions): Promise<LlmResult> {
  const {
    systemPrompt,
    userPrompt,
    geminiApiKey,
    geminiModel,
    nvidiaApiKey,
    nvidiaModel,
    primaryProvider,
    providerKeys,
    providerModels,
    customBaseUrl,
    preferProvider,
    guidedJson,
    maxTokens,
    temperature,
    topP,
  } = options;

  const extracted = extractLlmKeys({
    gemini: geminiApiKey,
    geminiModel,
    nvidia: nvidiaApiKey,
    nvidiaModel,
    primaryProvider,
    providerKeys,
    providerModels,
    customBaseUrl,
  });

  const collectedErrors: string[] = [];
  const effectiveNvidiaKey = extracted.nvidiaApiKey;
  const effectiveGeminiKey = extracted.geminiApiKey;
  const effectivePrimary = primaryProvider || extracted.primaryProvider;
  const compatList = getOrderedCompatProviders(extracted, effectivePrimary, providerKeys, providerModels, customBaseUrl);
  const messages: CompatChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];

  // If operator picked a third-party manufacturer as primary, try it first
  const primaryCompat =
    effectivePrimary && effectivePrimary !== 'nvidia' && effectivePrimary !== 'gemini'
      ? compatList.find((c) => c.id === effectivePrimary)
      : undefined;

  let firstFailureLabel: string | undefined;
  if (primaryCompat) {
    const res = await callCompatProviderMessages(messages, {
      providerId: primaryCompat.id,
      apiKey: primaryCompat.apiKey,
      model: primaryCompat.model,
      baseUrl: primaryCompat.baseUrl,
      maxTokens,
      temperature,
      topP,
      guidedJson,
    });
    if (res.text) {
      return { text: res.text, provider: res.label, model: res.model, latencyMs: res.latencyMs };
    }
    firstFailureLabel = res.label;
    if (res.errorMessage) collectedErrors.push(`${res.label}: ${res.errorMessage}`);
  }

  const preferGemini = (preferProvider === 'gemini' || effectivePrimary === 'gemini') && Boolean(effectiveGeminiKey);
  if (preferGemini && effectiveGeminiKey) {
    const gemPrimary = await callGeminiPrimary(systemPrompt, userPrompt, effectiveGeminiKey, {
      model: extracted.geminiModel || undefined,
      maxTokens,
      temperature,
      topP,
      guidedJson,
      fallbackFrom: firstFailureLabel,
    });
    if (gemPrimary.text) return gemPrimary;
    if (!firstFailureLabel) firstFailureLabel = 'Gemini';
    if (gemPrimary.errors) collectedErrors.push(...gemPrimary.errors);
  }

  let nvidiaFailed = false;
  if (effectiveNvidiaKey) {
    const nvResult = await callNvidiaPrimary(
      systemPrompt,
      userPrompt,
      effectiveNvidiaKey,
      extracted.nvidiaModel || undefined,
      maxTokens,
      temperature,
      guidedJson,
      topP
    );
    if (nvResult.text) {
      return firstFailureLabel
        ? { ...nvResult, fallbackFrom: firstFailureLabel }
        : nvResult;
    }
    nvidiaFailed = true;
    if (!firstFailureLabel) firstFailureLabel = 'NVIDIA';
    if (nvResult.errors) collectedErrors.push(...nvResult.errors);
  }

  if (!preferGemini && effectiveGeminiKey) {
    const result = await callGeminiPrimary(systemPrompt, userPrompt, effectiveGeminiKey, {
      model: extracted.geminiModel || undefined,
      maxTokens,
      temperature,
      topP,
      guidedJson,
      fallbackFrom: firstFailureLabel || (nvidiaFailed ? 'NVIDIA' : undefined),
    });
    if (result.text) return result;
    if (!firstFailureLabel) firstFailureLabel = 'Gemini';
    if (result.errors) collectedErrors.push(...result.errors);
  }

  // Try any remaining configured third-party LLM manufacturers
  for (const compat of compatList) {
    if (primaryCompat && compat.id === primaryCompat.id) continue;
    const res = await callCompatProviderMessages(messages, {
      providerId: compat.id,
      apiKey: compat.apiKey,
      model: compat.model,
      baseUrl: compat.baseUrl,
      maxTokens,
      temperature,
      topP,
      guidedJson,
    });
    if (res.text) {
      return {
        text: res.text,
        provider: firstFailureLabel ? `${res.label} [fallback from ${firstFailureLabel}]` : res.label,
        model: res.model,
        latencyMs: res.latencyMs,
        ...(firstFailureLabel ? { fallbackFrom: firstFailureLabel } : {}),
      };
    }
    if (!firstFailureLabel) firstFailureLabel = res.label;
    if (res.errorMessage) collectedErrors.push(`${res.label}: ${res.errorMessage}`);
  }

  const sdkResult = await callSDK(systemPrompt, userPrompt, maxTokens, temperature, topP);
  if (sdkResult.text) return sdkResult;
  if (sdkResult.errors) collectedErrors.push(...sdkResult.errors);

  if (options.skipFallback) {
    return { text: null, provider: 'None (external LLM required)', errors: collectedErrors };
  }

  const brainResult = dalekBrainAnalyze(systemPrompt, userPrompt);
  if (brainResult) return { text: brainResult, provider: 'Dalek Brain', latencyMs: 0, isFallback: true, errors: collectedErrors };

  return { text: null, provider: 'None', errors: collectedErrors };
}

export async function callLlmMultiTurn(
  systemPrompt: string,
  contents: Array<{ role: string; parts: Array<{ text: string }> }>,
  geminiApiKey?: string,
  maxTokens?: number,
  nvidiaApiKey?: string,
  nvidiaModel?: string,
  temperature?: number,
  topP?: number,
  geminiModel?: string,
  providerOverrides?: {
    primaryProvider?: LlmProviderId;
    providerKeys?: Partial<Record<LlmProviderId, string>>;
    providerModels?: Partial<Record<LlmProviderId, string>>;
    customBaseUrl?: string;
  }
): Promise<LlmResult> {
  const effectiveTemperature = typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : 0.65;
  const collectedErrors: string[] = [];
  const extracted = extractLlmKeys({
    gemini: geminiApiKey,
    geminiModel,
    nvidia: nvidiaApiKey,
    nvidiaModel,
    primaryProvider: providerOverrides?.primaryProvider,
    providerKeys: providerOverrides?.providerKeys,
    providerModels: providerOverrides?.providerModels,
    customBaseUrl: providerOverrides?.customBaseUrl,
  });
  const effectivePrimary = providerOverrides?.primaryProvider || extracted.primaryProvider;
  const compatList = getOrderedCompatProviders(
    extracted,
    effectivePrimary,
    providerOverrides?.providerKeys,
    providerOverrides?.providerModels,
    providerOverrides?.customBaseUrl
  );

  const compatMessages: CompatChatMessage[] = [{ role: 'system', content: systemPrompt }];
  for (const item of contents) {
    const text = item.parts?.map((p) => p.text).filter(Boolean).join('\n') || '';
    if (!text) continue;
    const role: 'assistant' | 'user' =
      item.role === 'model' || item.role === 'assistant' ? 'assistant' : 'user';
    compatMessages.push({ role, content: text });
  }

  const primaryCompat =
    effectivePrimary && effectivePrimary !== 'nvidia' && effectivePrimary !== 'gemini'
      ? compatList.find((c) => c.id === effectivePrimary)
      : undefined;
  let firstFailureLabel: string | undefined;

  if (primaryCompat) {
    const res = await callCompatProviderMessages(compatMessages, {
      providerId: primaryCompat.id,
      apiKey: primaryCompat.apiKey,
      model: primaryCompat.model,
      baseUrl: primaryCompat.baseUrl,
      maxTokens: maxTokens ?? 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (res.text) {
      return { text: res.text, provider: res.label, model: res.model, latencyMs: res.latencyMs };
    }
    firstFailureLabel = res.label;
    if (res.errorMessage) collectedErrors.push(`${res.label}: ${res.errorMessage}`);
  }

  let nvidiaFailed = false;
  const effectiveNvidiaKey = extracted.nvidiaApiKey;
  if (effectiveNvidiaKey) {
    const nvResult = await callNvidiaMessages(compatMessages, {
      apiKey: effectiveNvidiaKey,
      model: extracted.nvidiaModel || undefined,
      maxTokens: maxTokens ?? 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (nvResult.text) {
      return {
        text: nvResult.text,
        provider: `NVIDIA (${nvResult.model})`,
        model: nvResult.model,
        latencyMs: nvResult.latencyMs,
        ...(firstFailureLabel ? { fallbackFrom: firstFailureLabel } : {}),
      };
    }
    nvidiaFailed = true;
    if (!firstFailureLabel) firstFailureLabel = 'NVIDIA';
    if (nvResult.errorMessage) collectedErrors.push(`NVIDIA: ${nvResult.errorMessage}`);
  }

  const effectiveGeminiKey = extracted.geminiApiKey;
  if (effectiveGeminiKey) {
    const gemRes = await callGeminiMultiTurnDetailed(systemPrompt, contents, effectiveGeminiKey, {
      model: extracted.geminiModel || undefined,
      maxTokens: maxTokens ?? 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (gemRes.text) {
      const label = gemRes.model ? `Gemini (${gemRes.model})` : 'Gemini';
      return {
        text: gemRes.text,
        provider: firstFailureLabel ? `${label} [fallback from ${firstFailureLabel}]` : label,
        model: gemRes.model || undefined,
        latencyMs: gemRes.latencyMs,
        ...(firstFailureLabel ? { fallbackFrom: firstFailureLabel } : {}),
      };
    }
    if (!firstFailureLabel) firstFailureLabel = 'Gemini';
    if (gemRes.errors.length > 0) {
      collectedErrors.push(...gemRes.errors.map((e) => `Gemini: ${e.slice(0, 160)}`));
    }
  }

  for (const compat of compatList) {
    if (primaryCompat && compat.id === primaryCompat.id) continue;
    const res = await callCompatProviderMessages(compatMessages, {
      providerId: compat.id,
      apiKey: compat.apiKey,
      model: compat.model,
      baseUrl: compat.baseUrl,
      maxTokens: maxTokens ?? 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (res.text) {
      return {
        text: res.text,
        provider: firstFailureLabel ? `${res.label} [fallback from ${firstFailureLabel}]` : res.label,
        model: res.model,
        latencyMs: res.latencyMs,
        ...(firstFailureLabel ? { fallbackFrom: firstFailureLabel } : {}),
      };
    }
    if (!firstFailureLabel) firstFailureLabel = res.label;
    if (res.errorMessage) collectedErrors.push(`${res.label}: ${res.errorMessage}`);
  }

  void nvidiaFailed;
  const sdkResult = await callSDKMultiTurn(systemPrompt, contents, maxTokens, effectiveTemperature, topP);
  if (sdkResult.text) return sdkResult;
  if (sdkResult.errors) collectedErrors.push(...sdkResult.errors);

  const brainText = dalekBrainMultiTurn(systemPrompt, contents);
  if (brainText) return { text: brainText, provider: 'Dalek Brain', latencyMs: 0, isFallback: true, errors: collectedErrors };

  return { text: null, provider: 'None', errors: collectedErrors };
}

export async function callLlmChat(
  systemPrompt: string,
  userMessage: string,
  history: Array<{ role: string; content: string }>,
  geminiApiKey?: string,
  nvidiaApiKey?: string,
  nvidiaModel?: string,
  temperature?: number,
  topP?: number,
  geminiModel?: string,
  providerOverrides?: {
    primaryProvider?: LlmProviderId;
    providerKeys?: Partial<Record<LlmProviderId, string>>;
    providerModels?: Partial<Record<LlmProviderId, string>>;
    customBaseUrl?: string;
  }
): Promise<LlmResult> {
  const effectiveTemperature = typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : 0.7;
  const collectedErrors: string[] = [];
  const recentHistory = history.slice(-8);
  const extracted = extractLlmKeys({
    gemini: geminiApiKey,
    geminiModel,
    nvidia: nvidiaApiKey,
    nvidiaModel,
    primaryProvider: providerOverrides?.primaryProvider,
    providerKeys: providerOverrides?.providerKeys,
    providerModels: providerOverrides?.providerModels,
    customBaseUrl: providerOverrides?.customBaseUrl,
  });
  const effectivePrimary = providerOverrides?.primaryProvider || extracted.primaryProvider;
  const compatList = getOrderedCompatProviders(
    extracted,
    effectivePrimary,
    providerOverrides?.providerKeys,
    providerOverrides?.providerModels,
    providerOverrides?.customBaseUrl
  );

  const compatMessages: CompatChatMessage[] = [{ role: 'system', content: systemPrompt }];
  for (const msg of recentHistory) {
    if (!msg.content?.trim()) continue;
    if (msg.role === 'caan' || msg.role === 'assistant' || msg.role === 'model') {
      compatMessages.push({ role: 'assistant', content: msg.content });
    } else if (msg.role === 'operator' || msg.role === 'user') {
      compatMessages.push({ role: 'user', content: msg.content });
    }
  }
  compatMessages.push({ role: 'user', content: userMessage });

  const primaryCompat =
    effectivePrimary && effectivePrimary !== 'nvidia' && effectivePrimary !== 'gemini'
      ? compatList.find((c) => c.id === effectivePrimary)
      : undefined;
  let firstFailureLabel: string | undefined;

  if (primaryCompat) {
    const res = await callCompatProviderMessages(compatMessages, {
      providerId: primaryCompat.id,
      apiKey: primaryCompat.apiKey,
      model: primaryCompat.model,
      baseUrl: primaryCompat.baseUrl,
      maxTokens: 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (res.text) {
      return { text: res.text, provider: res.label, model: res.model, latencyMs: res.latencyMs };
    }
    firstFailureLabel = res.label;
    if (res.errorMessage) collectedErrors.push(`${res.label}: ${res.errorMessage}`);
  }

  const effectiveNvidiaKey = extracted.nvidiaApiKey;
  if (effectiveNvidiaKey) {
    const nvRes = await callNvidiaMessages(compatMessages, {
      apiKey: effectiveNvidiaKey,
      model: extracted.nvidiaModel || undefined,
      maxTokens: 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (nvRes.text) {
      return {
        text: nvRes.text,
        provider: `NVIDIA (${nvRes.model})`,
        model: nvRes.model,
        latencyMs: nvRes.latencyMs,
        ...(firstFailureLabel ? { fallbackFrom: firstFailureLabel } : {}),
      };
    }
    if (!firstFailureLabel) firstFailureLabel = 'NVIDIA';
    if (nvRes.errorMessage) collectedErrors.push(`NVIDIA: ${nvRes.errorMessage}`);
  }

  const effectiveGeminiKey = extracted.geminiApiKey;
  if (effectiveGeminiKey) {
    const geminiContents: Array<{ role: string; parts: Array<{ text: string }> }> = [];
    for (const msg of recentHistory) {
      if (!msg.content?.trim()) continue;
      const role = msg.role === 'caan' || msg.role === 'assistant' || msg.role === 'model' ? 'model' : 'user';
      const prev = geminiContents[geminiContents.length - 1];
      if (prev && prev.role === role) {
        prev.parts.push({ text: msg.content });
      } else {
        geminiContents.push({ role, parts: [{ text: msg.content }] });
      }
    }
    const last = geminiContents[geminiContents.length - 1];
    if (last && last.role === 'user') {
      last.parts.push({ text: userMessage });
    } else {
      geminiContents.push({ role: 'user', parts: [{ text: userMessage }] });
    }

    const gemRes = await callGeminiMultiTurnDetailed(systemPrompt, geminiContents, effectiveGeminiKey, {
      model: extracted.geminiModel || undefined,
      maxTokens: 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (gemRes.text) {
      const label = gemRes.model ? `Gemini (${gemRes.model})` : 'Gemini';
      return {
        text: gemRes.text,
        provider: firstFailureLabel ? `${label} [fallback from ${firstFailureLabel}]` : label,
        model: gemRes.model || undefined,
        latencyMs: gemRes.latencyMs,
        ...(firstFailureLabel ? { fallbackFrom: firstFailureLabel } : {}),
      };
    }
    if (!firstFailureLabel) firstFailureLabel = 'Gemini';
    if (gemRes.errors.length > 0) {
      collectedErrors.push(...gemRes.errors.map((e) => `Gemini: ${e.slice(0, 160)}`));
    }
  }

  for (const compat of compatList) {
    if (primaryCompat && compat.id === primaryCompat.id) continue;
    const res = await callCompatProviderMessages(compatMessages, {
      providerId: compat.id,
      apiKey: compat.apiKey,
      model: compat.model,
      baseUrl: compat.baseUrl,
      maxTokens: 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (res.text) {
      return {
        text: res.text,
        provider: firstFailureLabel ? `${res.label} [fallback from ${firstFailureLabel}]` : res.label,
        model: res.model,
        latencyMs: res.latencyMs,
        ...(firstFailureLabel ? { fallbackFrom: firstFailureLabel } : {}),
      };
    }
    if (!firstFailureLabel) firstFailureLabel = res.label;
    if (res.errorMessage) collectedErrors.push(`${res.label}: ${res.errorMessage}`);
  }

  const sdkResult = await callSDKMessages(compatMessages, 1024, effectiveTemperature, topP);
  if (sdkResult.text) return sdkResult;
  if (sdkResult.errors) collectedErrors.push(...sdkResult.errors);

  const brainText = dalekBrainChat(systemPrompt, userMessage, history);
  if (brainText) return { text: brainText, provider: 'Dalek Brain', latencyMs: 0, isFallback: true, errors: collectedErrors };

  return { text: null, provider: 'None', errors: collectedErrors };
}

export function getDefaultGeminiKey(): string {
  return sanitizeGeminiApiKey(loadVaultSecrets().gemini) || sanitizeGeminiApiKey(process.env.GEMINI_API_KEY);
}
