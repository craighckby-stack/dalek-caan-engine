import { NextRequest, NextResponse } from 'next/server';
import { sanitizeGeminiApiKey, verifyGeminiConnection } from '@/lib/gemini';
import { getDefaultNvidiaKey, sanitizeNvidiaApiKey, verifyNvidiaKey } from '@/lib/nvidia';
import { getDefaultGeminiKey } from '@/lib/llm-provider';
import {
  isValidLlmProviderId,
  sanitizeLlmModel,
  validateSafeCustomBaseUrl,
  type LlmProviderId,
} from '@/lib/llm-providers-registry';
import { sanitizeProviderApiKey, verifyCompatProviderConnection } from '@/lib/llm-compat-client';
import {
  loadVaultSecrets,
  resolveEnvCustomBaseUrl,
  resolveEnvProviderKey,
  resolveGithubToken,
} from '@/lib/v1/token-vault';

/** Evaluates POST cleanly within route.ts. */
export async function POST(req: NextRequest) {
  let activeProvider = '';

  try {
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, message: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { success: false, message: 'Invalid request payload.' },
        { status: 400 }
      );
    }

    const provider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : '';
    activeProvider = provider;
    const rawKey = typeof body.key === 'string' ? body.key.trim() : '';
    const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
    const rawBaseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';

    if (provider !== 'github' && !isValidLlmProviderId(provider)) {
      return NextResponse.json(
        { success: false, message: `Unknown provider: ${String(provider)}` },
        { status: 400 }
      );
    }

    if (/[\r\n\0]/.test(rawKey) || rawKey.length > 512) {
      return NextResponse.json(
        { success: false, message: 'Invalid API key format.' },
        { status: 400 }
      );
    }

    if (rawModel && !sanitizeLlmModel(rawModel)) {
      return NextResponse.json(
        { success: false, message: 'Invalid model identifier format.' },
        { status: 400 }
      );
    }

    if (provider === 'nvidia') {
      const effectiveKey = sanitizeNvidiaApiKey(rawKey) || getDefaultNvidiaKey();
      if (!effectiveKey) {
        return NextResponse.json({
          success: false,
          message: 'No valid NVIDIA API key provided or configured.',
        });
      }
      const check = await verifyNvidiaKey(effectiveKey, rawModel || undefined);
      return NextResponse.json({
        success: check.ok,
        model: check.model,
        message: check.message,
      });
    }

    if (provider === 'gemini') {
      const effectiveKey = sanitizeGeminiApiKey(rawKey) || getDefaultGeminiKey();
      if (!effectiveKey) {
        return NextResponse.json({
          success: false,
          message: 'No valid Gemini API key configured. Set GEMINI_API_KEY in Settings > Secrets.',
        });
      }

      const check = await verifyGeminiConnection(effectiveKey);
      return NextResponse.json({
        success: check.ok,
        model: check.model,
        message: check.message,
        ...(check.geoblocked ? { geoblocked: true } : {}),
      });
    }

    if (provider === 'github') {
      const effectiveKey = await resolveGithubToken(rawKey);
      if (!effectiveKey) {
        return NextResponse.json({
          success: false,
          message: 'No GitHub token provided.',
        });
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch('https://api.github.com/user', {
          headers: {
            Authorization: `Bearer ${effectiveKey}`,
            Accept: 'application/vnd.github.v3+json',
          },
          signal: controller.signal,
        });
        if (res.ok) {
          const data = await res.json();
          return NextResponse.json({
            success: true,
            message: `GitHub connected as @${data.login}.`,
          });
        }
        let errText = '';
        try { errText = await res.text(); } catch { /* ignore */ }
        return NextResponse.json({ success: false, message: `GitHub error: ${errText.slice(0, 200)}` });
      } finally {
        clearTimeout(timeoutId);
      }
    }

    // All other LLM manufacturers (OpenAI, Anthropic, DeepSeek, Groq, Mistral, xAI, OpenRouter, etc.)
    const providerId = provider as LlmProviderId;
    const vault = loadVaultSecrets();
    const effectiveKey =
      sanitizeProviderApiKey(rawKey) ||
      sanitizeProviderApiKey(vault.providerKeys?.[providerId]) ||
      resolveEnvProviderKey(providerId);

    if (!effectiveKey) {
      return NextResponse.json({
        success: false,
        message: `No valid API key provided or saved for ${providerId}.`,
      });
    }

    let effectiveBaseUrl: string | undefined;
    if (providerId === 'custom') {
      const candidateUrl = rawBaseUrl || vault.customBaseUrl || resolveEnvCustomBaseUrl();
      const urlCheck = validateSafeCustomBaseUrl(candidateUrl);
      if (!urlCheck.ok || !urlCheck.normalized) {
        return NextResponse.json(
          { success: false, message: urlCheck.error || 'Valid public HTTPS base URL is required for custom endpoints.' },
          { status: 400 }
        );
      }
      effectiveBaseUrl = urlCheck.normalized;
    }

    const effectiveModel = sanitizeLlmModel(rawModel) || vault.providerModels?.[providerId];
    const check = await verifyCompatProviderConnection({
      providerId,
      apiKey: effectiveKey,
      model: effectiveModel,
      baseUrl: effectiveBaseUrl,
    });

    return NextResponse.json({
      success: check.ok,
      model: check.model,
      message: check.message,
    });
  } catch (error) {
    console.error('Test connection error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    const isTimeout = error instanceof Error && (error.name === 'AbortError' || error.message.includes('abort'));

    if (activeProvider === 'gemini' && isTimeout) {
      return NextResponse.json({
        success: false,
        message: 'Gemini unreachable (timeout). Dalek Brain engine active.',
        geoblocked: true,
      });
    }

    return NextResponse.json({
      success: false,
      message: `Connection test failed for ${activeProvider || 'unknown'} provider: ${errorMessage}`,
    });
  }
}