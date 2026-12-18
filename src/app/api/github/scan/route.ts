/**
 * route.ts — Enhanced GitHub repository scanner with circuit breaker,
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
  sortScannedFilesByPriority,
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

/** Circuit breaker tracker. */
const circuitState: { state: CircuitState; failureCount: number; lastFailure: number } = {
  state: CircuitState.CLOSED,
  failureCount: 0,
  lastFailure: 0,
};

type ScanError = Error & { code?: string };

const DEFAULT_BREAKER_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 3,
  timeout: 10_000,
  resetTimeout: 60_000,
};

/** Executes request with circuit breaker protection. */
async function guardedFetch<T>(url: string, options: RequestInit): Promise<T> {
  const config = DEFAULT_BREAKER_CONFIG;
  const now = Date.now();

  if (circuitState.state === CircuitState.OPEN && now - circuitState.lastFailure < config.resetTimeout) {
    throw Object.assign(new Error('Circuit breaker open'), { code: 'CIRCUIT_OPEN' });
  }

  if (circuitState.state === CircuitState.HALF_OPEN && now - circuitState.lastFailure < config.resetTimeout) {
    circuitState.state = CircuitState.CLOSED;
    circuitState.failureCount = 0;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.timeout);

  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timeoutId);
    if (!response.ok) {
      throw Object.assign(new Error(`HTTP ${response.status}`), { code: 'HTTP_ERROR' });
    }
    return (await response.json()) as T;
  } catch (error) {
    clearTimeout(timeoutId);
    circuitState.failureCount++;
    circuitState.lastFailure = now;
    if (circuitState.failureCount >= config.failureThreshold) {
      circuitState.state = CircuitState.OPEN;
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
  options?: { includeArtifacts?: boolean }
): ScanResponse {
  if (!Array.isArray(data.tree)) {
    throw Object.assign(new Error('No tree data returned. Check the branch name.'), { code: 'NO_TREE' });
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

  const prioritized = sortScannedFilesByPriority(kept);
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
  };
}

/** Handles successful scan response. */
function handleSuccess(
  data: { tree: unknown[]; truncated?: boolean },
  options?: { includeArtifacts?: boolean }
): NextResponse {
  const result = processTreeResponse(data, options);
  return NextResponse.json(result);
}

/** Handles error response. */
function handleError(error: unknown): NextResponse {
  const err = error as ScanError;
  console.error('Scan repo error:', err);
  return NextResponse.json({ error: err.message || 'Unknown error' }, { status: err.code === 'CIRCUIT_OPEN' ? 503 : 500 });
}

/** Main POST handler for GitHub repository scanning. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const body = await req.json().catch(() => null);
    const request = parseRequestBody(body);
    if (!request) {
      return NextResponse.json({ error: 'Invalid or missing parameter(s).' }, { status: 400 });
    }
    const url = `https://api.github.com/repos/${encodeURIComponent(request.owner)}/${encodeURIComponent(request.repo)}/git/trees/${encodeBranchRef(request.branch)}?recursive=1`;
    const data = await guardedFetch<{ tree: unknown[]; truncated?: boolean }>(url, {
      headers: {
        Authorization: `Bearer ${request.token}`,
        Accept: 'application/vnd.github.v3+json',
      },
    });
    return handleSuccess(data, { includeArtifacts: request.includeArtifacts });
  } catch (error) {
    return handleError(error);
  }
}