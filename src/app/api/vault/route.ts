/**
 * src/app/api/vault/route.ts
 * @file Core API endpoint for secure token vault management (CRUD operations for secrets).
 * @description Provides GET for vault status and POST for securing (save) or clearing secrets.
 * @author DARLEK CANN (Supreme Code Evolution Controller)
 * @module VaultAPI
 * @siphon Context: Bounded control flow from craighckby-stack/V1, robust input validation from Microsoft/TypeScript standards.
 */
import { NextRequest, NextResponse } from 'next/server';
import { clearVaultSecrets, getVaultStatus, saveVaultSecrets } from '@/lib/v1/token-vault';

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
}

interface RequestBody {
  action: VaultAction;
  secrets?: SavePayload;
}

/**
 * Helper function to generate a standardized API error response.
 * @param status HTTP status code.
 * @param message User-friendly error message.
 * @returns NextResponse object.
 */
const createErrorResponse = (status: number, message: string): NextResponse => {
  return NextResponse.json({ success: false, error: message }, { status, headers: NO_STORE_HEADERS });
};

/**
 * Evaluates GET cleanly for vault status.
 * @returns NextResponse with vault status.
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
 * @param secrets The secrets object from the request.
 * @returns true if valid, false otherwise, and an error message.
 */
const validateSecrets = (secrets: SavePayload): { isValid: boolean, message?: string } => {
  const secretFields: Array<keyof SavePayload> = ['github', 'nvidia', 'gemini'] as const;

  for (const field of secretFields) {
    const val = secrets[field];
    if (val !== undefined) {
      if (typeof val !== 'string' || new RegExp('[\\r\\n\\0]').test(val) || val.length > 512) {
        return { isValid: false, message: `Invalid ${field} credential format (must be string, <512 chars, no control chars).` };
      }
    }
  }

  // Validate nvidiaModel specifically
  if (secrets.nvidiaModel !== undefined) {
    const trimmedModel = secrets.nvidiaModel.trim();
    if (typeof secrets.nvidiaModel !== 'string' || (trimmedModel.length > 0 && !VALID_NVIDIA_MODEL_RE.test(trimmedModel))) {
      return { isValid: false, message: 'Invalid nvidiaModel format.' };
    }
  }

  return { isValid: true };
};

/**
 * Handles the POST request for vault actions (clear/save).
 * @param req NextRequest object.
 * @returns NextResponse based on the action result.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const body = await req.json().catch(() => null);

    if (!body || typeof body !== 'object') {
      return createErrorResponse(400, 'Invalid JSON request body.');
    }

    const typedBody = body as RequestBody;
    const { action, secrets } = typedBody;

    if (!secrets || typeof secrets !== 'object') {
      return createErrorResponse(400, 'Missing secrets payload.');
    }

    switch (action) {
      case 'clear':
        // Atomic operation: Clear and report status
        return NextResponse.json({ success: true, message: 'Server token vault cleared.', vault: clearVaultSecrets() }, { headers: NO_STORE_HEADERS });

      case 'save':
        // 1. Input Validation
        const validationResult = validateSecrets(secrets as SavePayload);
        if (!validationResult.isValid) {
          return createErrorResponse(400, validationResult.message || 'Secret validation failed.');
        }

        // 2. Persistence
        const vaultState = saveVaultSecrets({
          github: secrets.github,
          nvidia: secrets.nvidia,
          gemini: secrets.gemini,
          nvidiaModel: secrets.nvidiaModel,
        });

        // 3. Success Response
        return NextResponse.json({ success: true, message: 'Credentials sealed with AES-256-GCM on server.', vault: vaultState }, { headers: NO_STORE_HEADERS });

      default:
        // This case is theoretically unreachable due to Union Type definition but maintained for runtime safety against external manipulation.
        return createErrorResponse(400, `Unsupported vault action: ${String(action)}`);
    }
  } catch (err) {
    console.error('[Vault POST] Execution Error:', err);
    const errorMessage = err instanceof Error ? err.message : 'Vault operation failed due to internal system error.';
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
