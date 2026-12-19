/**
 * route.ts — Enhanced GitHub repository scaaner with circuit breaker,
 * structured validation, and telemetry hooks.
 */
import { NextRequest, NextResponse } from 'next/server';
import type { GitHubFile } from '@/lib/types';
import {
  encodeBranchRef,
  describeGithubValidationIssues,
} from '@/lib/github-validation';
import { resolveGithubToken } from '@/lib/v1/token-vault';
import {
  classifyScanExclusion,
  sortScaanedFilesByPriority,
  type ScanExclusionBreakdown,
} from '@/lib/v1/scan-filter';

/** Request interface for GitHub scan operations. */
interface ScanRequest {
  readonly token: string;
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly includeArtifacts?: boolean;
}

/** Successful response interface. */
interface ScanResponse {
  readonly files: GitHubFile[];
  readonly total: number;
  readonly truncated: boolean;
  readonly repoTotal: number;
  readonly excludedCount: number;
  readonly excludedBreakdown: ScanExclusionBreakdown;
  readonly resolvedBranch?: string;
}

/** Circuit breaker states. */
enum CircuitState {
  CLOSED = 'CLOSED',
  OPEN = 'OPEN',
  HALF_OPEN = 'HALF_OPEN',
}

/** Circuit breaker configuration. */
interface CircuitBreakerConfig {
  readonly failureThreshold: number;
  readonly timeout: number;
  readonly resetTimeout: number;
}

/** Circuit breaker tracker (only trips on upstream 5xx/network/timeout failures, never 4xx). */
const circuitState: { state: CircuitState; failureCount: number; lastFailure: number } = {
  state: CircuitState.CLOSED,
  failureCount: 0,
  lastFailure: 0,
};

type ScanError = Error & { code?: string; status?: number };

const DEFAULT_BREAKER_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 3,
  timeout: 10_000,
  resetTimeout: 60_000,
};

function makeHttpError(message: string, status: number, code = 'GITHUB_HTTP_ERROR'): ScanError {
  return Object.assign(new Error(message), { code, status });
}

interface GuardedResponse<T> {
  ok: boolean;
  status: number;
  data?: T;
  errorText?: string;
}

/** Executes GitHub request with circuit breaker protection for network/5xx faults. */
async function guardedFetch<T>(url: string, options: RequestInit): Promise<GuardedResponse<T>> {
  const config = DEFAULT_BREAKER_CONFIG;
  const now = Date.now();

  if (circuitState.state === CircuitState.OPEN) {
    if (now - circuitState.lastFailure < config.resetTimeout) {
      throw Object.assign(new Error('GitHub scan circuit breaker open; retry shortly.'), {
        code: 'CIRCUIT_OPEN',
        status: 503,
      });
    }
    circuitState.state = CircuitState.HALF_OPEN;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.timeout);

  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timeoutId);

    if (response.status >= 500) {
      circuitState.failureCount++;
      circuitState.lastFailure = now;
      if (circuitState.failureCount >= config.failureThreshold) {
        circuitState.state = CircuitState.OPEN;
      }
      const errText = await response.text().catch(() => response.statusText);
      throw makeHttpError(
        `GitHub upstream error (HTTP ${response.status}): ${errText.slice(0, 160)}`,
        response.status
      );
    }

    circuitState.state = CircuitState.CLOSED;
    circuitState.failureCount = 0;

    if (!response.ok) {
      const errText = await response.text().catch(() => response.statusText);
      return { ok: false, status: response.status, errorText: errText };
    }

    return { ok: true, status: response.status, data: (await response.json()) as T };
  } catch (error) {
    clearTimeout(timeoutId);
    const err = error as ScanError;
    if (err.code !== 'GITHUB_HTTP_ERROR' && err.code !== 'CIRCUIT_OPEN') {
      circuitState.failureCount++;
      circuitState.lastFailure = now;
      if (circuitState.failureCount >= config.failureThreshold) {
        circuitState.state = CircuitState.OPEN;
      }
    }
    throw error;
  }
}

/** Filters items by type and validity. */
function filterByBlobAndValidity(item: { type?: unknown; path?: unknown }): item is { type: string; path: string } {
  return item?.type === 'blob' && typeof item?.path === 'string';
}

/** Transforms GitHub tree item to file metadata. */
function transformToFile(item: { path: string; size?: number; type: string; sha?: string }): GitHubFile {
  return {
    path: item.path,
    size: typeof item.size === 'number' ? item.size : 0,
    type: item.type,
    sha: item.sha,
  };
}

/** Parses and validates JSON request body. */
function parseRequestBody(body: unknown): ScanRequest | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { token, owner, repo, branch, includeArtifacts } = body as Record<string, unknown>;
  const resolvedToken = resolveGithubToken(token);
  const issues = describeGithubValidationIssues({ token: resolvedToken, owner, repo, branch });
  if (issues.length > 0) return null;
  return {
    token: resolvedToken,
    owner: String(owner).trim(),
    repo: String(repo).trim(),
    branch: String(branch).trim(),
    includeArtifacts: includeArtifacts === true,
  };
}

/** Processes GitHub tree response into clean file list. */
function processTreeResponse(
  data: { tree: unknown[]; truncated?: boolean },
  options?: { includeArtifacts?: boolean; resolvedBranch?: string }
): ScanResponse {
  if (!Array.isArray(data.tree)) {
    throw makeHttpError('No tree data returned. Check the branch name.', 404, 'NO_TREE');
  }
  const treeEntries = data.tree as Array<{ type?: unknown; path?: unknown; size?: number; sha?: string }>;
  const breakdown: ScanExclusionBreakdown = {
    sensitive: 0,
    dependenciesAndBuild: 0,
    artifactsAndLogs: 0,
    legalAndMeta: 0,
  };

  const kept: GitHubFile[] = [];
  for (const item of treeEntries) {
    if (!filterByBlobAndValidity(item)) continue;
    const excludedBy = classifyScanExclusion(item.path, {
      includeArtifacts: options?.includeArtifacts,
    });
    if (excludedBy) {
      breakdown[excludedBy] += 1;
      continue;
    }
    kept.push(transformToFile(item));
  }

  const prioritized = sortScaanedFilesByPriority(kept);
  const repoTotal = treeEntries.filter((item) => item?.type === 'blob').length;
  const excludedCount =
    breakdown.sensitive +
    breakdown.dependenciesAndBuild +
    breakdown.artifactsAndLogs +
    breakdown.legalAndMeta;

  return {
    files: prioritized,
    total: prioritized.length,
    truncated: Boolean(data.truncated),
    repoTotal,
    excludedCount,
    excludedBreakdown: breakdown,
    ...(options?.resolvedBranch ? { resolvedBranch: options.resolvedBranch } : {}),
  };
}

/** Handles successful scan response. */
function handleSuccess(
  data: { tree: unknown[]; truncated?: boolean },
  options?: { includeArtifacts?: boolean; resolvedBranch?: string }
): NextResponse {
  const result = processTreeResponse(data, options);
  return NextResponse.json(result);
}

/** Handles error response without triggering spurious uncaught server error overlays on 4xx. */
function handleError(error: unknown): NextResponse {
  const err = error as ScanError;
  const status =
    err.code === 'CIRCUIT_OPEN'
      ? 503
      : typeof err.status === 'number' && err.status >= 400 && err.status < 600
        ? err.status
        : 500;
  if (status >= 500) {
    console.warn('[GitHub Scan] Upstream/internal error:', err.message);
  }
  return NextResponse.json({ error: err.message || 'Unknown scan error' }, { status });
}

/** Main POST handler for GitHub repository scaaning. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const body = await req.json().catch(() => null);
    const request = parseRequestBody(body);
    if (!request) {
      return NextResponse.json({ error: 'Invalid or missing parameter(s).' }, { status: 400 });
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${request.token}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'DALEK-CAAN-Evolution-Engine',
    };

    const ownerEnc = encodeURIComponent(request.owner);
    const repoEnc = encodeURIComponent(request.repo);
    const treeUrl = `https://api.github.com/repos/${ownerEnc}/${repoEnc}/git/trees/${encodeBranchRef(request.branch)}?recursive=1`;

    const primaryRes = await guardedFetch<{ tree: unknown[]; truncated?: boolean }>(treeUrl, { headers });
    if (primaryRes.ok && primaryRes.data) {
      return handleSuccess(primaryRes.data, {
        includeArtifacts: request.includeArtifacts,
        resolvedBranch: request.branch,
      });
    }

    if (primaryRes.status === 404) {
      // Check if repo exists with a different default branch (e.g., master instead of main)
      const metaUrl = `https://api.github.com/repos/${ownerEnc}/${repoEnc}`;
      const metaRes = await guardedFetch<{ default_branch?: string }>(metaUrl, { headers });
      if (!metaRes.ok) {
        if (metaRes.status === 404) {
          throw makeHttpError(
            `Repository "${request.owner}/${request.repo}" was not found on GitHub (or token lacks access).`,
            404
          );
        }
        throw makeHttpError(
          `GitHub error accessing "${request.owner}/${request.repo}" (HTTP ${metaRes.status}).`,
          metaRes.status
        );
      }

      const defaultBranch = String(metaRes.data?.default_branch || '').trim();
      if (defaultBranch && defaultBranch !== request.branch) {
        const fallbackUrl = `https://api.github.com/repos/${ownerEnc}/${repoEnc}/git/trees/${encodeBranchRef(defaultBranch)}?recursive=1`;
        const fallbackRes = await guardedFetch<{ tree: unknown[]; truncated?: boolean }>(fallbackUrl, {
          headers,
        });
        if (fallbackRes.ok && fallbackRes.data) {
          return handleSuccess(fallbackRes.data, {
            includeArtifacts: request.includeArtifacts,
            resolvedBranch: defaultBranch,
          });
        }
        if (fallbackRes.status === 409) {
          return handleSuccess({ tree: [] }, {
            includeArtifacts: request.includeArtifacts,
            resolvedBranch: defaultBranch,
          });
        }
      }

      throw makeHttpError(
        `Branch "${request.branch}" not found in "${request.owner}/${request.repo}"${defaultBranch ? ` (default branch: "${defaultBranch}")` : ''}.`,
        404
      );
    }

    if (primaryRes.status === 409) {
      // Empty GitHub repository returns 409 from git/trees
      return handleSuccess({ tree: [] }, {
        includeArtifacts: request.includeArtifacts,
        resolvedBranch: request.branch,
      });
    }

    throw makeHttpError(
      `GitHub scan failed for "${request.owner}/${request.repo}@${request.branch}" (HTTP ${primaryRes.status}).`,
      primaryRes.status
    );
  } catch (error) {
    return handleError(error);
  }
}