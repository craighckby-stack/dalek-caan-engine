/**
 * src/app/api/vault/route.ts
 * @file Core API endpoint for secure token vault management (CRUD operations for secrets).
 * @description Provides GET for vault status and POST for securing (save) or clearing secrets.
 * @author DALEK CAAN (Supreme Code Evolution Controller)
 * @module VaultAPI
 * @siphon Context: Bounded control flow from craighckby-stack/V1, robust input validation from Microsoft/TypeScript standards.
 */
import { NextRequest, NextResponse } from 'next/server';
import { clearVaultSecrets, getVaultStatus, saveVaultSecrets } from '@/lib/v1/token-vault';
import {
  isValidLlmProviderId,
  sanitizeLlmModel,
  validateSafeCustomBaseUrl,
} from '@/lib/llm-providers-registry';

// Regex for validating NVIDIA model format
const VALID_NVIDIA_MODEL_RE: RegExp = /^[a-zA-Z0-9._/-]{2,120}$/;

// Define reusable header configuration
const NO_STORE_HEADERS: HeadersInit = { 'Cache-Control': 'no-store, no-cache, must-revalidate' };

// Define types for request body structure using Discriminated Unions
type VaultAction = 'clear' | 'save';

interface SavePayload {
  github?: string;
  nvidia?: string;
  gemini?: string;
  nvidiaModel?: string;
  primaryProvider?: string;
  providerKeys?: Record<string, unknown>;
  providerModels?: Record<string, unknown>;
  customBaseUrl?: string;
}

interface RequestBody {
  action: VaultAction;
  secrets?: SavePayload;
}

/**
 * Helper function to generate a standardized API error response.
 */
const createErrorResponse = (status: number, message: string): NextResponse => {
  return NextResponse.json({ success: false, error: message }, { status, headers: NO_STORE_HEADERS });
};

/**
 * Evaluates GET cleanly for vault status.
 */
export async function GET(): Promise<NextResponse> {
  try {
    const status = getVaultStatus();
    return NextResponse.json({ success: true, vault: status }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    console.error('[Vault GET] Error:', err);
    const errorMessage = err instanceof Error ? err.message : 'Failed to inspect vault.';
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

/**
 * Validates and processes the secrets payload based on defined rules.
 */
const validateSecrets = (secrets: SavePayload): { isValid: boolean; message?: string } => {
  const secretFields: Array<'github' | 'nvidia' | 'gemini'> = ['github', 'nvidia', 'gemini'];

  for (const field of secretFields) {
    const val = secrets[field];
    if (val !== undefined) {
      if (typeof val !== 'string' || /[\r\n\0]/.test(val) || val.length > 512) {
        return { isValid: false, message: `Invalid ${field} credential format (must be string, <512 chars, no control chars).` };
      }
    }
  }

  // Validate nvidiaModel specifically
  if (secrets.nvidiaModel !== undefined) {
    if (typeof secrets.nvidiaModel !== 'string') {
      return { isValid: false, message: 'Invalid nvidiaModel format.' };
    }
    const trimmedModel = secrets.nvidiaModel.trim();
    if (trimmedModel.length > 0 && !VALID_NVIDIA_MODEL_RE.test(trimmedModel)) {
      return { isValid: false, message: 'Invalid nvidiaModel format.' };
    }
  }

  if (secrets.primaryProvider !== undefined && secrets.primaryProvider !== '') {
    if (!isValidLlmProviderId(secrets.primaryProvider)) {
      return { isValid: false, message: 'Unsupported LLM provider identifier.' };
    }
  }

  if (secrets.providerKeys !== undefined) {
    if (!secrets.providerKeys || typeof secrets.providerKeys !== 'object' || Array.isArray(secrets.providerKeys)) {
      return { isValid: false, message: 'Invalid providerKeys payload.' };
    }
    for (const [providerId, keyVal] of Object.entries(secrets.providerKeys)) {
      if (!isValidLlmProviderId(providerId)) {
        return { isValid: false, message: `Unsupported provider key entry: ${providerId}.` };
      }
      if (typeof keyVal !== 'string' || /[\r\n\0]/.test(keyVal) || keyVal.length > 512) {
        return { isValid: false, message: `Invalid API key format for ${providerId}.` };
      }
    }
  }

  if (secrets.providerModels !== undefined) {
    if (!secrets.providerModels || typeof secrets.providerModels !== 'object' || Array.isArray(secrets.providerModels)) {
      return { isValid: false, message: 'Invalid providerModels payload.' };
    }
    for (const [providerId, modelVal] of Object.entries(secrets.providerModels)) {
      if (!isValidLlmProviderId(providerId)) {
        return { isValid: false, message: `Unsupported provider model entry: ${providerId}.` };
      }
      if (typeof modelVal !== 'string') {
        return { isValid: false, message: `Invalid model format for ${providerId}.` };
      }
      if (modelVal.trim().length > 0 && !sanitizeLlmModel(modelVal)) {
        return { isValid: false, message: `Invalid model identifier for ${providerId}.` };
      }
    }
  }

  if (secrets.customBaseUrl !== undefined && secrets.customBaseUrl !== '') {
    const check = validateSafeCustomBaseUrl(secrets.customBaseUrl);
    if (!check.ok) {
      return { isValid: false, message: check.error || 'Invalid customBaseUrl.' };
    }
  }

  return { isValid: true };
};

/**
 * Handles the POST request for vault actions (clear/save).
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const body = await req.json().catch(() => null);

    if (!body || typeof body !== 'object') {
      return createErrorResponse(400, 'Invalid JSON request body.');
    }

    const typedBody = body as RequestBody;
    const { action, secrets } = typedBody;

    switch (action) {
      case 'clear':
        return NextResponse.json(
          { success: true, message: 'Server token vault cleared.', vault: clearVaultSecrets() },
          { headers: NO_STORE_HEADERS }
        );

      case 'save': {
        if (!secrets || typeof secrets !== 'object' || Array.isArray(secrets)) {
          return createErrorResponse(400, 'Missing secrets payload.');
        }

        const validationResult = validateSecrets(secrets);
        if (!validationResult.isValid) {
          return createErrorResponse(400, validationResult.message || 'Secret validation failed.');
        }

        const vaultState = saveVaultSecrets({
          github: secrets.github,
          nvidia: secrets.nvidia,
          gemini: secrets.gemini,
          nvidiaModel: secrets.nvidiaModel,
          primaryProvider: secrets.primaryProvider,
          providerKeys: secrets.providerKeys,
          providerModels: secrets.providerModels,
          customBaseUrl: secrets.customBaseUrl,
        });

        return NextResponse.json(
          { success: true, message: 'Credentials sealed with AES-256-GCM on server.', vault: vaultState },
          { headers: NO_STORE_HEADERS }
        );
      }

      default:
        return createErrorResponse(400, `Unsupported vault action: ${String(action)}`);
    }
  } catch (err) {
    console.error('[Vault POST] Execution Error:', err);
    const errorMessage = err instanceof Error ? err.message : 'Vault operation failed due to internal system error.';
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
