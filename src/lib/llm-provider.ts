/**
 * DARLEK CANN v3.1 — Unified LLM Provider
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
import { loadVaultSecrets } from './v1/token-vault';

type ZAIType = Awaited<ReturnType<typeof ZAI.create>>;

interface LlmGateState {
  zaiPromise: Promise<ZAIType> | null;
  sdkBlockedUntil: number;
  sdkStrikes: number;
}

const LLM_GATE_SLOT = '__darlekLlmGateState';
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
}

export function extractLlmKeys(apiKeys: unknown): ExtractedLlmKeys {
  const keysObj = apiKeys && typeof apiKeys === 'object' ? (apiKeys as Record<string, unknown>) : {};
  const vault = loadVaultSecrets();

  const geminiApiKey =
    sanitizeGeminiApiKey(keysObj.gemini) ||
    sanitizeGeminiApiKey(vault.gemini) ||
    sanitizeGeminiApiKey(process.env.GEMINI_API_KEY);
  const geminiModel =
    typeof keysObj.geminiModel === 'string' && keysObj.geminiModel.trim()
      ? keysObj.geminiModel.trim()
      : (process.env.GEMINI_MODEL || '').trim();
  const nvidiaApiKey =
    sanitizeNvidiaApiKey(keysObj.nvidia) ||
    sanitizeNvidiaApiKey(vault.nvidia) ||
    getDefaultNvidiaKey();
  const nvidiaModel =
    typeof keysObj.nvidiaModel === 'string' && keysObj.nvidiaModel.trim()
      ? keysObj.nvidiaModel.trim()
      : vault.nvidiaModel || getDefaultNvidiaModel();

  return { geminiApiKey, geminiModel, nvidiaApiKey, nvidiaModel };
}

export function hasExternalLlmConfigured(apiKeys?: unknown): boolean {
  const { geminiApiKey, nvidiaApiKey } = extractLlmKeys(apiKeys);
  if (Boolean(geminiApiKey) || Boolean(nvidiaApiKey)) {
    return true;
  }
  return hasSdkConfig();
}

export function llmProviderHealthSnapshot() {
  const gs = gateState();
  const now = Date.now();
  return {
    gemini: geminiHealthSnapshot(),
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
    preferProvider,
    guidedJson,
    maxTokens,
    temperature,
    topP,
  } = options;

  const collectedErrors: string[] = [];
  const effectiveNvidiaKey = sanitizeNvidiaApiKey(nvidiaApiKey) || getDefaultNvidiaKey();
  const effectiveGeminiKey = sanitizeGeminiApiKey(geminiApiKey) || getDefaultGeminiKey();

  if (preferProvider === 'gemini' && effectiveGeminiKey) {
    const gemPrimary = await callGeminiPrimary(systemPrompt, userPrompt, effectiveGeminiKey, {
      model: geminiModel,
      maxTokens,
      temperature,
      topP,
      guidedJson,
    });
    if (gemPrimary.text) return gemPrimary;
    if (gemPrimary.errors) collectedErrors.push(...gemPrimary.errors);
  }

  let nvidiaFailed = false;
  if (effectiveNvidiaKey) {
    const nvResult = await callNvidiaPrimary(
      systemPrompt,
      userPrompt,
      effectiveNvidiaKey,
      nvidiaModel,
      maxTokens,
      temperature,
      guidedJson,
      topP
    );
    if (nvResult.text) {
      return preferProvider === 'gemini' && effectiveGeminiKey
        ? { ...nvResult, fallbackFrom: 'Gemini' }
        : nvResult;
    }
    nvidiaFailed = true;
    if (nvResult.errors) collectedErrors.push(...nvResult.errors);
  }

  if (preferProvider !== 'gemini' && effectiveGeminiKey) {
    const result = await callGeminiPrimary(systemPrompt, userPrompt, effectiveGeminiKey, {
      model: geminiModel,
      maxTokens,
      temperature,
      topP,
      guidedJson,
      fallbackFrom: nvidiaFailed ? 'NVIDIA' : undefined,
    });
    if (result.text) return result;
    if (result.errors) collectedErrors.push(...result.errors);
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
  geminiModel?: string
): Promise<LlmResult> {
  const effectiveTemperature = typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : 0.65;
  const collectedErrors: string[] = [];

  let nvidiaFailed = false;
  const effectiveNvidiaKey = sanitizeNvidiaApiKey(nvidiaApiKey) || getDefaultNvidiaKey();
  if (effectiveNvidiaKey) {
    const nvMessages: Array<{ role: 'system' | 'assistant' | 'user'; content: string }> = [
      { role: 'system', content: systemPrompt },
    ];
    for (const item of contents) {
      const text = item.parts?.map((p) => p.text).filter(Boolean).join('\n') || '';
      if (!text) continue;
      const role: 'assistant' | 'user' =
        item.role === 'model' || item.role === 'assistant' ? 'assistant' : 'user';
      nvMessages.push({ role, content: text });
    }
    const nvResult = await callNvidiaMessages(nvMessages, {
      apiKey: effectiveNvidiaKey,
      model: nvidiaModel,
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
      };
    }
    nvidiaFailed = true;
    if (nvResult.errorMessage) collectedErrors.push(`NVIDIA: ${nvResult.errorMessage}`);
  }

  const effectiveGeminiKey = sanitizeGeminiApiKey(geminiApiKey) || getDefaultGeminiKey();
  if (effectiveGeminiKey) {
    const gemRes = await callGeminiMultiTurnDetailed(systemPrompt, contents, effectiveGeminiKey, {
      model: geminiModel,
      maxTokens: maxTokens ?? 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (gemRes.text) {
      const label = gemRes.model ? `Gemini (${gemRes.model})` : 'Gemini';
      return {
        text: gemRes.text,
        provider: nvidiaFailed ? `${label} [fallback from NVIDIA]` : label,
        model: gemRes.model || undefined,
        latencyMs: gemRes.latencyMs,
        ...(nvidiaFailed ? { fallbackFrom: 'NVIDIA' } : {}),
      };
    }
    if (gemRes.errors.length > 0) {
      collectedErrors.push(...gemRes.errors.map((e) => `Gemini: ${e.slice(0, 160)}`));
    }
    if (gemRes.geoblocked) {
      console.warn('[LLM MultiTurn] Gemini geoblocked — falling back.');
    } else if (gemRes.errors.some((e) => e.includes('429') || e.toLowerCase().includes('quota'))) {
      console.warn('[LLM MultiTurn] Gemini quota limit reached (429) — falling back.');
    }
  }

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
  geminiModel?: string
): Promise<LlmResult> {
  const effectiveTemperature = typeof temperature === 'number' && Number.isFinite(temperature) ? temperature : 0.7;
  const collectedErrors: string[] = [];
  const recentHistory = history.slice(-8);

  let nvidiaFailed = false;
  const effectiveNvidiaKey = sanitizeNvidiaApiKey(nvidiaApiKey) || getDefaultNvidiaKey();
  if (effectiveNvidiaKey) {
    const nvMessages: Array<{ role: 'system' | 'assistant' | 'user'; content: string }> = [
      { role: 'system', content: systemPrompt },
    ];
    for (const msg of recentHistory) {
      if (!msg.content?.trim()) continue;
      if (msg.role === 'caan' || msg.role === 'assistant' || msg.role === 'model') {
        nvMessages.push({ role: 'assistant', content: msg.content });
      } else if (msg.role === 'operator' || msg.role === 'user') {
        nvMessages.push({ role: 'user', content: msg.content });
      }
    }
    nvMessages.push({ role: 'user', content: userMessage });

    const nvRes = await callNvidiaMessages(nvMessages, {
      apiKey: effectiveNvidiaKey,
      model: nvidiaModel,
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
      };
    }
    nvidiaFailed = true;
    if (nvRes.errorMessage) collectedErrors.push(`NVIDIA: ${nvRes.errorMessage}`);
  }

  const effectiveGeminiKey = sanitizeGeminiApiKey(geminiApiKey) || getDefaultGeminiKey();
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
      model: geminiModel,
      maxTokens: 1024,
      temperature: effectiveTemperature,
      topP,
    });
    if (gemRes.text) {
      const label = gemRes.model ? `Gemini (${gemRes.model})` : 'Gemini';
      return {
        text: gemRes.text,
        provider: nvidiaFailed ? `${label} [fallback from NVIDIA]` : label,
        model: gemRes.model || undefined,
        latencyMs: gemRes.latencyMs,
        ...(nvidiaFailed ? { fallbackFrom: 'NVIDIA' } : {}),
      };
    }
    if (gemRes.errors.length > 0) {
      collectedErrors.push(...gemRes.errors.map((e) => `Gemini: ${e.slice(0, 160)}`));
    }
    if (gemRes.geoblocked) {
      console.warn('[LLM Chat] Gemini geoblocked — falling back.');
    } else if (gemRes.errors.some((e) => e.includes('429') || e.toLowerCase().includes('quota'))) {
      console.warn('[LLM Chat] Gemini quota limit reached (429) — falling back.');
    }
  }

  const sdkMessages: Array<{ role: 'system' | 'assistant' | 'user'; content: string }> = [
    { role: 'system', content: systemPrompt },
  ];
  for (const msg of recentHistory) {
    if (!msg.content?.trim()) continue;
    if (msg.role === 'caan' || msg.role === 'assistant' || msg.role === 'model') {
      sdkMessages.push({ role: 'assistant', content: msg.content });
    } else if (msg.role === 'operator' || msg.role === 'user') {
      sdkMessages.push({ role: 'user', content: msg.content });
    }
  }
  sdkMessages.push({ role: 'user', content: userMessage });

  const sdkResult = await callSDKMessages(sdkMessages, 1024, effectiveTemperature, topP);
  if (sdkResult.text) return sdkResult;
  if (sdkResult.errors) collectedErrors.push(...sdkResult.errors);

  const brainText = dalekBrainChat(systemPrompt, userMessage, history);
  if (brainText) return { text: brainText, provider: 'Dalek Brain', latencyMs: 0, isFallback: true, errors: collectedErrors };

  return { text: null, provider: 'None', errors: collectedErrors };
}

export function getDefaultGeminiKey(): string {
  return sanitizeGeminiApiKey(loadVaultSecrets().gemini) || sanitizeGeminiApiKey(process.env.GEMINI_API_KEY);
}
