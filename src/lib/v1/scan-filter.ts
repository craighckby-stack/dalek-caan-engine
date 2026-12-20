/**
 * scan-filter.ts — Smart Repository Target Filter & Source Prioritizer
 * Filters out benchmark evaluation logs, patch/diff artifacts, lockfiles, legal files,
 * and build directories so evolution cycles target executable source code.
 */

import type { GitHubFile } from '../types';
import { isSensitiveLocalPath } from '../github-validation';

export type ScanExclusionCategory =
  | 'sensitive'
  | 'dependenciesAndBuild'
  | 'artifactsAndLogs'
  | 'legalAndMeta';

export interface ScanExclusionBreakdown {
  sensitive: number;
  dependenciesAndBuild: number;
  artifactsAndLogs: number;
  legalAndMeta: number;
}

const DEPENDENCY_BUILD_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '__pycache__',
  '.svn',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  '.venv',
  'venv',
  'coverage',
  '.turbo',
  '.cache',
]);

const ARTIFACT_LOG_DIRS = new Set([
  'logs',
  'log',
  'run_evaluation',
  'eval_logs',
  'runs',
  'outputs',
  'output_logs',
  'artifacts',
  'loop-state',
]);

const LOCK_AND_META_FILES = new Set([
  '.ds_store',
  'thumbs.db',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'cargo.lock',
  'poetry.lock',
  'pipfile.lock',
]);

const LEGAL_FILES = new Set([
  'license',
  'license.md',
  'license.txt',
  'licence',
  'licence.md',
  'licence.txt',
  'copying',
  'copying.txt',
  'notice',
  'notice.txt',
  'patents',
]);

const ARTIFACT_LOG_FILES = new Set([
  'test_output.txt',
  'patch.diff',
  'model_patch.diff',
  'eval.sh',
  'run_instance.log',
  'dev.log',
]);

const ARTIFACT_LOG_EXTENSIONS = [
  '.log',
  '.diff',
  '.patch',
  '.out',
  '.tmp',
  '.bak',
  '.map',
  '.min.js',
  '.min.css',
  '.pyc',
  '.pyo',
  '.swp',
  '.swo',
];

const SOURCE_CODE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mts',
  '.cts',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.rb',
  '.php',
  '.swift',
];

const CONFIG_EXTENSIONS = [
  '.json',
  '.yml',
  '.yaml',
  '.toml',
  '.sh',
  '.bash',
  '.sql',
  '.prisma',
  '.css',
  '.scss',
  '.html',
];

export function classifyScanExclusion(
  rawPath: string,
  options?: { includeArtifacts?: boolean }
): ScanExclusionCategory | null {
  const normalized = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return 'artifactsAndLogs';

  if (isSensitiveLocalPath(normalized)) {
    return 'sensitive';
  }

  const segments = normalized.split('/').filter(Boolean);
  const dirsLower = segments.slice(0, -1).map((s) => s.toLowerCase());
  const baseLower = (segments[segments.length - 1] || '').toLowerCase();

  if (dirsLower.some((d) => DEPENDENCY_BUILD_DIRS.has(d))) {
    return 'dependenciesAndBuild';
  }

  if (LOCK_AND_META_FILES.has(baseLower)) {
    return 'legalAndMeta';
  }

  if (options?.includeArtifacts) {
    return null;
  }

  if (LEGAL_FILES.has(baseLower)) {
    return 'legalAndMeta';
  }

  if (
    dirsLower.some((d) => ARTIFACT_LOG_DIRS.has(d)) ||
    ARTIFACT_LOG_FILES.has(baseLower) ||
    ARTIFACT_LOG_EXTENSIONS.some((ext) => baseLower.endsWith(ext))
  ) {
    return 'artifactsAndLogs';
  }

  return null;
}

export function shouldExcludeScanPath(
  rawPath: string,
  options?: { includeArtifacts?: boolean }
): boolean {
  return classifyScanExclusion(rawPath, options) !== null;
}

const PRIMARY_SOURCE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mts',
  '.cts',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.cs',
  '.rb',
  '.php',
  '.swift',
];

const SECONDARY_SOURCE_EXTENSIONS = ['.c', '.cpp', '.cc', '.h', '.hpp'];

const VENDORED_SOURCE_DIRS = ['dep', 'deps', 'vendor', 'third_party', 'third-party', 'external', 'extern', 'vendored'];

export function getSourcePriorityTier(filePath: string): number {
  const normalized = filePath.trim().replace(/\\/g, '/').toLowerCase();
  const segments = normalized.split('/').filter(Boolean);
  const dirs = segments.slice(0, -1);
  const isVendored = dirs.some((d) => VENDORED_SOURCE_DIRS.includes(d));

  if (!isVendored && PRIMARY_SOURCE_EXTENSIONS.some((ext) => normalized.endsWith(ext))) {
    return 0;
  }
  if (!isVendored && SECONDARY_SOURCE_EXTENSIONS.some((ext) => normalized.endsWith(ext))) {
    return 1;
  }
  if (SOURCE_CODE_EXTENSIONS.some((ext) => normalized.endsWith(ext))) {
    return 2;
  }
  if (CONFIG_EXTENSIONS.some((ext) => normalized.endsWith(ext))) {
    return 3;
  }
  return 4;
}

export function sortScannedFilesByPriority(files: GitHubFile[]): GitHubFile[] {
  return [...files].sort((a, b) => {
    const tierDiff = getSourcePriorityTier(a.path) - getSourcePriorityTier(b.path);
    if (tierDiff !== 0) return tierDiff;
    return a.path.localeCompare(b.path);
  });
}
