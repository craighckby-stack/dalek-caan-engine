/**
 * route.ts — GitHub Branches API Route
 *
 * Provides a typed, resilient endpoint for fetching GitHub repository branches.
 * Features request validation, cancellation support, timeout handling,
 * and structured error categorization for robust integration.
 *
 * Architectural siphons: Type-safe patterns from Microsoft TypeScript,
 * error handling from Vercel AI SDK, and autonomous loop gating from
 * user's loop-v2 project.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { describeGithubValidationIssues } from '@/lib/github-validation';
import { resolveGithubToken } from '@/lib/v1/token-vault';

// --- Type Definitions ---

const GithubBranchesRequestSchema = z.object({
  token: z.string().optional(),
  owner: z.string().min(1, 'Owner is required').describe('The repository owner/organization name.'),
  repo: z.string().min(1, 'Repo is required').describe('The repository name.'),
}).strict();

type GithubBranchesRequest = z.infer<typeof GithubBranchesRequestSchema>;

interface GithubBranch {
  name: string;
  default: boolean;
  commit_sha?: string;
}

type GithubBranchesSuccessResponse = {
  success: true;
  branches: GithubBranch[];
};

type GithubBranchesErrorResponse = {
  success: false;
  error: string;
  details?: unknown;
};

type GithubBranchesResponse = GithubBranchesSuccessResponse | GithubBranchesErrorResponse;


// --- Constants ---

const GITHUB_API_BASE = 'https://api.github.com';
const DEFAULT_TIMEOUT_MS = 15_000;

// --- Main Handler ---

export async function POST(req: NextRequest) {
  // 1. Parse and validate request body with Zod schema validation
  let body: GithubBranchesRequest;
  try {
    const raw = await req.json();
    const parsed = GithubBranchesRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: 'Invalid request body',
          details: parsed.error.format(),
        },
        { status: 400 }
      );
    }
    body = parsed.data;
  } catch (parseError) {
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to parse JSON request body',
        details: parseError instanceof Error ? parseError.message : 'Unknown parsing error',
      },
      { status: 400 }
    );
  }

  // 2. Resolve authentication token
  let resolvedToken: string | null | undefined;
  try {
    resolvedToken = resolveGithubToken(body.token);
  } catch (tokenError) {
    return NextResponse.json(
      {
        success: false,
        error: 'Authentication failed: token resolution threw an error',
        details: tokenError instanceof Error ? tokenError.message : 'Token resolution error',
      },
      { status: 500 }
    );
  }

  if (!resolvedToken) {
    return NextResponse.json(
      {
        success: false,
        error: 'Authentication failed: unable to resolve GitHub token',
      },
      { status: 401 }
    );
  }

  // 3. Validate GitHub parameters using dedicated validator
  let validationIssues: string[];
  try {
    validationIssues = describeGithubValidationIssues({
      token: resolvedToken,
      owner: body.owner,
      repo: body.repo,
    });
  } catch (validationError) {
    return NextResponse.json(
      {
        success: false,
        error: 'GitHub parameter validation failed',
        details: validationError instanceof Error ? validationError.message : 'Validation error',
      },
      { status: 500 }
    );
  }

  if (validationIssues.length > 0) {
    return NextResponse.json(
      {
        success: false,
        error: `Invalid parameter(s): ${validationIssues.join('; ')}`,
      },
      { status: 400 }
    );
  }

  // 4. Fetch branches with timeout and cancellation support
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);

  try {
    const response = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(body.owner)}/${encodeURIComponent(body.repo)}/branches`,
      {
        headers: {
          Authorization: `Bearer ${resolvedToken}`,
          Accept: 'application/vnd.github.v3+json',
        },
        signal: controller.signal,
      }
    );

    // Clear the timeout since we got a response
    clearTimeout(timeoutId);

    if (!response.ok) {
      let errData: { message?: string; [key: string]: unknown } = {};
      try {
        errData = await response.json();
      } catch {
        errData = { message: response.statusText || `GitHub API returned ${response.status}` };
      }
      const errorMessage = errData.message || `GitHub API returned ${response.status}`;

      return NextResponse.json(
        {
          success: false,
          error: errorMessage,
          status: response.status,
        },
        { status: response.status }
      );
    }

    const data = await response.json();
    const branches: GithubBranch[] = Array.isArray(data)
      ? data.map((b: { name: string; default?: boolean }) => ({
          name: b.name,
          default: !!b.default,
        }))
      : [];

    return NextResponse.json<GithubBranchesResponse>({
      success: true,
      branches,
    });
  } catch (error) {
    // 5. Handle cancellation and other errors
    clearTimeout(timeoutId);

    if (error instanceof DOMException && error.name === 'AbortError') {
      return NextResponse.json(
        {
          success: false,
          error: 'Request timed out while fetching GitHub branches',
        },
        { status: 408 }
      );
    }

    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json(
      {
        success: false,
        error: message,
      },
      { status: 500 }
    );
  } finally {
    // Ensure timeout cleanup even after resolution
    clearTimeout(timeoutId);
  }
}