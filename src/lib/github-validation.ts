/**
 * github-validation.ts — TypeScript module
 * Key units: validateGithubToken, isValidGithubOwner, isValidGithubRepo, isValidBranchName, isValidGitSha, sanitizeRepoFilePath
 */
import path from 'path';

/** Evaluates validateGithubToken cleanly within github-validation.ts. */
export function validateGithubToken(token: unknown): token is string {
  return (
    typeof token === 'string' &&
    token.trim().length > 0 &&
    token.length <= 512 &&
    !/[\r\n\0]/.test(token)
  );
}

export function isValidGithubOwner(owner: unknown): owner is string {
  if (typeof owner !== 'string') return false;
  const trimmed = owner.trim();
  if (!trimmed || trimmed.length > 39) return false;
  return /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(trimmed);
}

export function isValidGithubRepo(repo: unknown): repo is string {
  if (typeof repo !== 'string') return false;
  const trimmed = repo.trim();
  if (!trimmed || trimmed.length > 100) return false;
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('..')) return false;
  return /^[a-zA-Z0-9._-]+$/.test(trimmed);
}

export function isValidBranchName(branch: unknown): branch is string {
  if (typeof branch !== 'string') return false;
  const trimmed = branch.trim();
  if (!trimmed || trimmed.length > 255) return false;
  if (trimmed.startsWith('/') || trimmed.endsWith('/') || trimmed.startsWith('.') || trimmed.endsWith('.')) {
    return false;
  }
  if (trimmed.endsWith('.lock') || trimmed.includes('..') || trimmed.includes('//') || trimmed.includes('@{')) {
    return false;
  }
  if (/[\x00-\x20\x7f~^:?*[\\\]]/.test(trimmed)) {
    return false;
  }
  return true;
}

export function isValidGitSha(sha: unknown): sha is string {
  return typeof sha === 'string' && /^[0-9a-fA-F]{7,64}$/.test(sha.trim());
}

export function sanitizeRepoFilePath(filePath: unknown): string | null {
  if (typeof filePath !== 'string') return null;
  const raw = filePath.trim();
  if (!raw || raw.length > 1024) return null;
  if (/[\0\\?#\r\n]/.test(raw)) return null;

  const stripped = raw.replace(/^\/+|\/+$/g, '');
  if (!stripped) return null;

  const segments = stripped.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return null;
    }
  }
  return segments.join('/');
}

export function encodeRepoFilePath(cleanPath: string): string {
  return cleanPath.split('/').map(encodeURIComponent).join('/');
}

export function encodeBranchRef(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/');
}

const NON_SECRET_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template']);

export function isSensitiveLocalPath(cleanPath: string): boolean {
  const lower = cleanPath.toLowerCase();
  const base = lower.split('/').pop() || '';
  if ((base === '.env' || base.startsWith('.env.')) && !NON_SECRET_ENV_TEMPLATES.has(base)) {
    return true;
  }
  if (lower.endsWith('.db') || lower.endsWith('.db-wal') || lower.endsWith('.db-shm') || lower.endsWith('.sqlite')) {
    return true;
  }
  return false;
}

export function describeGithubValidationIssues(params: {
  token?: unknown;
  owner?: unknown;
  repo?: unknown;
  branch?: unknown;
  filePath?: unknown;
  checkSensitivePath?: boolean;
}): string[] {
  const issues: string[] = [];
  if (params.token !== undefined && !validateGithubToken(params.token)) {
    issues.push('token (missing or invalid GitHub PAT — reconnect GitHub in Setup)');
  }
  if (params.owner !== undefined && !isValidGithubOwner(params.owner)) {
    issues.push(`owner ("${String(params.owner ?? '').slice(0, 60)}" is missing or invalid)`);
  }
  if (params.repo !== undefined && !isValidGithubRepo(params.repo)) {
    issues.push(`repo ("${String(params.repo ?? '').slice(0, 80)}" is missing or invalid)`);
  }
  if (params.branch !== undefined && !isValidBranchName(params.branch)) {
    issues.push(`branch ("${String(params.branch ?? '').slice(0, 80)}" is missing or invalid)`);
  }
  if (params.filePath !== undefined) {
    const cleanPath = sanitizeRepoFilePath(params.filePath);
    if (!cleanPath) {
      issues.push(`file path ("${String(params.filePath ?? '').slice(0, 120)}" is empty or contains disallowed characters)`);
    } else if (params.checkSensitivePath && isSensitiveLocalPath(cleanPath)) {
      issues.push(`file path ("${cleanPath}" is a protected secret/database file)`);
    }
  }
  return issues;
}

const BLOCKED_REBOOT_SEGMENTS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '__pycache__', '.svn', 'loop-state']);

export function resolveConfinedRebootPath(projectRoot: string, rawPath: string): string | null {
  const cleanPath = sanitizeRepoFilePath(rawPath);
  if (!cleanPath || isSensitiveLocalPath(cleanPath)) return null;

  const segments = cleanPath.split('/');
  if (segments.some((seg) => BLOCKED_REBOOT_SEGMENTS.has(seg.toLowerCase()))) {
    return null;
  }

  const resolvedRoot = path.resolve(projectRoot);
  const resolvedTarget = path.resolve(resolvedRoot, cleanPath);

  if (!resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return resolvedTarget;
}
