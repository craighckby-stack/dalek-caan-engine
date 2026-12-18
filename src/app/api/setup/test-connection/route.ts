import { NextRequest, NextResponse } from 'next/server';
import { sanitizeGeminiApiKey, verifyGeminiConnection } from '@/lib/gemini';
import { getDefaultNvidiaKey, sanitizeNvidiaApiKey, verifyNvidiaKey } from '@/lib/nvidia';

import { getDefaultGeminiKey } from '@/lib/llm-provider';
import { resolveGithubToken } from '@/lib/v1/token-vault';

const VALID_NVIDIA_MODEL_RE = /^[a-zA-Z0-9._/-]{2,120}$/;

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

    const provider = typeof body.provider === 'string' ? body.provider.trim() : '';
    activeProvider = provider;
    const rawKey = typeof body.key === 'string' ? body.key.trim() : '';
    const rawModel = typeof body.model === 'string' ? body.model.trim() : '';

    if (provider !== 'gemini' && provider !== 'github' && provider !== 'nvidia') {
      return NextResponse.json(
        { success: false, message: `Unknown provider: ${String(provider)}` },
        { status: 400 }
      );
    }

    if (/[\r\n\0]/.test(rawKey)) {
      return NextResponse.json(
        { success: false, message: 'Invalid API key format.' },
        { status: 400 }
      );
    }

    if (rawModel && !VALID_NVIDIA_MODEL_RE.test(rawModel)) {
      return NextResponse.json(
        { success: false, message: 'Invalid model identifier format.' },
        { status: 400 }
      );
    }

    switch (provider) {
      case 'nvidia': {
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

      case 'gemini': {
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

      case 'github': {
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
          // Attempt to read error body safely, handle cases where body might be empty/non-text
          let errText = '';
          try { errText = await res.text(); } catch { /* ignore */ }
          return NextResponse.json({ success: false, message: `GitHub error: ${errText.slice(0, 200)}` });
        } finally {
          clearTimeout(timeoutId);
        }
      }
    }
  } catch (error) {
    console.error('Test connection error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    
    // Check for timeout specifically using AbortController signal termination pattern if available
    const isTimeout = error instanceof Error && (error.name === 'AbortError' || error.message.includes('abort'));
    
    if (activeProvider === 'gemini' && isTimeout) {
      return NextResponse.json({
        success: false,
        message: 'Gemini unreachable (timeout). Dalek Brain engine active.',
        geoblocked: true,
      });
    }
    
    // Fallback for other errors, ensuring provider context is used if available
    return NextResponse.json({ success: false, message: `Connection test failed for ${activeProvider || 'unknown'} provider: ${errorMessage}` });
  }
}