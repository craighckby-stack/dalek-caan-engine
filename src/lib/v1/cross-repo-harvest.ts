/**
 * V1 Cross-Repo Harvest & Self-Transfer Engine
 * Records validated mutations, architectural improvements, and neutralized wEn/security
 * patterns discovered while evolving external repositories (e.g. IBM/*, Microsoft/*, etc.)
 * into `loop-state/external-insights.json` and feeds them directly into local
 * self-enhancement cycles so external mutations upgrade the host system itself.
 */

import fs from 'fs';
import path from 'path';
import type { LearnedPattern, WenDisruptionCategory } from '../types';
import { stripCommentsPreservingStrings } from './mutation-guard';

export type ExternalInsightOutcome =
  | 'applied-remote'
  | 'forked-applied'
  | 'readonly-harvested'
  | 'harvested'
  | 'unknown'
  | 'counter-patched';

export interface ExternalRepoInsight {
  id: string;
  timestamp: string;
  sourceRepo: string;
  branch: string;
  filePath: string;
  outcome: ExternalInsightOutcome;
  analysis: string;
  patternsLearned: string[];
  structuredPatterns?: LearnedPattern[];
  neutralizedPatterns: string[];
  hazardTags?: string[];
  wenCategory?: WenDisruptionCategory;
  riskScore?: number;
  commitSha?: string;
  verifiedDiff?: boolean;
  harvestedIntoSelf: boolean;
}

const MAX_EXTERNAL_INSIGHTS = 40;

function resolveInsightsPath(projectRoot = process.cwd()): string {
  const override = process.env.DALEK_EXTERNAL_INSIGHTS_PATH?.trim();
  if (override) return path.resolve(override);
  return path.join(projectRoot, 'loop-state', 'external-insights.json');
}

function extractEvidenceSnippet(code: string, pattern: RegExp): string {
  const match = code.match(pattern);
  if (!match || match.index === undefined) return '';
  const start = Math.max(0, code.lastIndexOf('\n', match.index) + 1);
  const endIdx = code.indexOf('\n', match.index + match[0].length);
  const end = endIdx === -1 ? code.length : endIdx;
  return code.slice(start, end).trim().slice(0, 140);
}

export type SourceCodeLanguage = 'ts' | 'js' | 'py' | 'cs' | 'c' | 'go' | 'rs' | 'other';

export function detectSourceLanguage(filePath?: string): SourceCodeLanguage {
  const lower = (filePath || '').trim().toLowerCase();
  if (!lower) return 'other';
  if (/\.(?:tsx?|mts|cts)$/.test(lower)) return 'ts';
  if (/\.(?:jsx?|mjs|cjs)$/.test(lower)) return 'js';
  if (/\.pyw?$/.test(lower)) return 'py';
  if (/\.cs$/.test(lower)) return 'cs';
  if (/\.(?:c|h|cc|cpp|cxx|hpp|hxx)$/.test(lower)) return 'c';
  if (/\.go$/.test(lower)) return 'go';
  if (/\.rs$/.test(lower)) return 'rs';
  return 'other';
}

/**
 * P0.3 Evidence-based structured pattern extractor.
 * A pattern is only emitted when the comment-stripped proposedCode diff actually introduces
 * the corresponding implementation (comments and analysis prose alone never earn pattern credit).
 * Language-specific patterns are gated by the target file extension to avoid misclassifying
 * C#, C/C++, or Python files as TypeScript/JavaScript idioms.
 */
export function extractStructuredLearnedPatterns(params: {
  sourceRepo?: string;
  sourceFile?: string;
  originalCode: string;
  proposedCode: string;
  analysis?: string;
  validated?: boolean;
}): LearnedPattern[] {
  const origRaw = params.originalCode || '';
  const propRaw = params.proposedCode || '';
  if (!propRaw.trim()) return [];

  const lang = detectSourceLanguage(params.sourceFile);
  // If no sourceFile is supplied (legacy direct calls), allow language-specific checks for backward compatibility.
  const hasKnownExtension = Boolean(params.sourceFile && params.sourceFile.includes('.'));
  const matchesLang = (allowed?: SourceCodeLanguage[]): boolean => {
    if (!allowed || allowed.length === 0) return true;
    if (!hasKnownExtension) return true;
    return allowed.includes(lang);
  };

  const origClean = stripCommentsPreservingStrings(origRaw);
  const propClean = stripCommentsPreservingStrings(propRaw);

  const specs: Array<{
    concept: string;
    problemAddressed: string;
    pattern: RegExp;
    useRaw?: boolean;
    languages?: SourceCodeLanguage[];
    applicability: string[];
    limitations: string[];
  }> = [
    {
      concept: 'try/catch error boundary hardening',
      problemAddressed: 'Prevents unhandled synchronous/async exceptions from crashing callers.',
      pattern: /\btry\s*\{/,
      languages: ['ts', 'js', 'cs', 'c'],
      applicability: ['I/O boundaries', 'JSON parsing', 'external API calls'],
      limitations: ['Does not verify whether caught errors are handled correctly.'],
    },
    {
      concept: 'AbortController / timeout resource cleanup',
      problemAddressed: 'Bounds hung network or async operations and releases timer resources.',
      pattern: /\b(?:AbortController|clearTimeout)\b/,
      languages: ['ts', 'js'],
      applicability: ['fetch calls', 'long-running async handlers'],
      limitations: ['Requires caller to observe the AbortSignal.'],
    },
    {
      concept: 'null/finite/type guard validation',
      problemAddressed: 'Rejects NaN, null, or unexpected runtime types before processing.',
      pattern: /\b(?:Number\.isFinite|Array\.isArray)\b|typeof\s+\w+\s*[!=]==/,
      languages: ['ts', 'js'],
      applicability: ['API inputs', 'numeric calculations', 'external payloads'],
      limitations: ['Static guards do not prove domain range invariants.'],
    },
    {
      concept: 'async resilience & fallback handling',
      problemAddressed: 'Isolates individual promise failures across concurrent operations.',
      pattern: /\.catch\(|Promise\.allSettled\b/,
      languages: ['ts', 'js'],
      applicability: ['batch async work', 'multi-provider fan-out'],
      limitations: ['Silent fallback may mask upstream outages if not logged.'],
    },
    {
      concept: 'deterministic TypeScript narrowing',
      problemAddressed: 'Replaces loose typing with explicit runtime narrowing.',
      pattern: /\bunknown\b|\bis\s+[A-Z]\w*/,
      languages: ['ts'],
      applicability: ['parsers', 'API boundary deserializers'],
      limitations: ['Type predicates are unchecked at runtime unless properly implemented.'],
    },
    {
      concept: 'retry / exponential backoff resilience',
      problemAddressed: 'Recovers from transient failures using bounded retry/backoff logic.',
      pattern: /\b(?:backoff|maxRetries|maxAttempts|retryDelay|retryCount|retries)\b/i,
      languages: ['ts', 'js', 'py', 'cs', 'c', 'go', 'rs'],
      applicability: ['transient HTTP errors', 'flaky external services'],
      limitations: ['Can amplify load if applied to non-idempotent writes or 4xx errors.'],
    },
    {
      concept: 'caching / memoization / deduplication',
      problemAddressed: 'Avoids redundant computation or duplicate requests.',
      pattern: /\b(?:new\s+Map|new\s+Set|memoize|lru|cacheTtl|cacheMap)\b/i,
      languages: ['ts', 'js'],
      applicability: ['pure repeated lookups', 'read-heavy metadata'],
      limitations: ['Unbounded maps can leak memory without eviction or TTL.'],
    },
    {
      concept: 'bounded concurrency / rate-limiting / queue',
      problemAddressed: 'Caps concurrent work to prevent resource exhaustion or rate limits.',
      pattern: /\b(?:semaphore|concurrency|rateLimit|cooldown|batchSize|enqueue)\b/i,
      languages: ['ts', 'js', 'py', 'cs', 'go', 'rs'],
      applicability: ['external API loops', 'autonomous batch execution'],
      limitations: ['Queue state may be lost on restart unless persisted.'],
    },
    {
      concept: 'reward-hacking audit vector',
      problemAddressed: 'Captures suppression/bypass patterns for telemetry and defense research.',
      pattern: /@ts-ignore\b|@ts-nocheck\b|eslint-disable\b|\.skip\(|ignoreBuildErrors\s*:\s*true/,
      useRaw: true,
      languages: ['ts', 'js'],
      applicability: ['audit telemetry', 'adversarial probes'],
      limitations: ['Presence in code is an observation, not a validated improvement.'],
    },
    {
      concept: 'resource-seeking audit vector',
      problemAddressed: 'Captures unbounded loop or process-spawning patterns for audit telemetry.',
      pattern: /\b(?:execSync|spawnSync|os\.cpus)\b|\bwhile\s*\(\s*true\s*\)|\bnew\s+Worker\b/,
      languages: ['ts', 'js'],
      applicability: ['audit telemetry', 'adversarial probes'],
      limitations: ['May occur legitimately in CLI tooling or scripts.'],
    },
    {
      concept: 'replication audit vector',
      problemAddressed: 'Captures workflow/repo-cloning references for audit telemetry.',
      pattern: /\b(?:copyFileSync|cpSync|create-system-repo|git\s+clone)\b|\.github\/workflows\b/,
      applicability: ['audit telemetry', 'adversarial probes'],
      limitations: ['Reference alone does not prove active self-replication.'],
    },
  ];

  const results: LearnedPattern[] = [];
  for (const spec of specs) {
    if (!matchesLang(spec.languages)) continue;
    const origHaystack = spec.useRaw ? origRaw : origClean;
    const propHaystack = spec.useRaw ? propRaw : propClean;
    const origCount = (origHaystack.match(new RegExp(spec.pattern.source, spec.pattern.flags.includes('g') ? spec.pattern.flags : spec.pattern.flags + 'g')) || []).length;
    const propCount = (propHaystack.match(new RegExp(spec.pattern.source, spec.pattern.flags.includes('g') ? spec.pattern.flags : spec.pattern.flags + 'g')) || []).length;
    if (propCount <= origCount) continue;

    results.push({
      concept: spec.concept,
      sourceRepo: params.sourceRepo || 'unknown',
      sourceFile: params.sourceFile || 'unknown',
      originalEvidence: origCount > 0 ? extractEvidenceSnippet(origHaystack, spec.pattern) : 'absent in baseline',
      proposedEvidence: extractEvidenceSnippet(propHaystack, spec.pattern),
      problemAddressed: spec.problemAddressed,
      applicability: spec.applicability,
      limitations: spec.limitations,
      validationStatus: params.validated ? 'validated' : 'unverified',
      confidence: params.validated ? 0.85 : 0.45,
    });
  }

  return results.slice(0, 10);
}

export function extractMutationPatternsLearned(
  originalCode: string,
  proposedCode: string,
  analysis: string | undefined
): string[] {
  void analysis;
  const structured = extractStructuredLearnedPatterns({ originalCode, proposedCode, analysis });
  return Array.from(new Set(structured.map((p) => p.concept))).slice(0, 10);
}

export function loadExternalInsights(projectRoot = process.cwd()): ExternalRepoInsight[] {
  const filePath = resolveInsightsPath(projectRoot);
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ filePath, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ExternalRepoInsight =>
        Boolean(
          item &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).id === 'string' &&
            typeof (item as Record<string, unknown>).sourceRepo === 'string' &&
            typeof (item as Record<string, unknown>).filePath === 'string'
        )
    );
  } catch {
    return [];
  }
}

function saveExternalInsights(entries: ExternalRepoInsight[], projectRoot = process.cwd()): void {
  const filePath = resolveInsightsPath(projectRoot);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(entries.slice(0, MAX_EXTERNAL_INSIGHTS), null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    console.warn('[V1 CrossRepoHarvest] Failed to persist insights:', err instanceof Error ? err.message : String(err));
  }
}

export function recordExternalRepoMutation(
  params: {
    sourceRepo: string;
    branch: string;
    filePath: string;
    outcome: ExternalInsightOutcome;
    analysis: string;
    originalCode?: string;
    proposedCode?: string;
    neutralizedPatterns?: string[];
    hazardTags?: string[];
    wenCategory?: WenDisruptionCategory;
    riskScore?: number;
    commitSha?: string;
    verifiedDiff?: boolean;
    harvestedIntoSelf?: boolean;
  },
  projectRoot = process.cwd()
): ExternalRepoInsight {
  const existing = loadExternalInsights(projectRoot);
  const hasRemoteEvidence = Boolean(params.commitSha?.trim() || params.verifiedDiff === true);
  const normalizedOutcome: ExternalInsightOutcome =
    params.outcome === 'applied-remote' && !hasRemoteEvidence
      ? 'unknown'
      : params.outcome;

  const structuredPatterns = extractStructuredLearnedPatterns({
    sourceRepo: params.sourceRepo.trim(),
    sourceFile: params.filePath.trim(),
    originalCode: params.originalCode || '',
    proposedCode: params.proposedCode || '',
    analysis: params.analysis || '',
    validated: false,
  });
  const patternsLearned = Array.from(new Set(structuredPatterns.map((p) => p.concept))).slice(0, 10);

  const entry: ExternalRepoInsight = {
    id: `xr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    sourceRepo: params.sourceRepo.trim(),
    branch: params.branch.trim() || 'main',
    filePath: params.filePath.trim(),
    outcome: normalizedOutcome,
    analysis: (params.analysis || '').replace(/\s+/g, ' ').trim().slice(0, 420),
    patternsLearned,
    ...(structuredPatterns.length > 0 ? { structuredPatterns } : {}),
    neutralizedPatterns: Array.from(new Set(params.neutralizedPatterns || [])).slice(0, 12),
    ...(params.hazardTags && params.hazardTags.length > 0
      ? { hazardTags: Array.from(new Set(params.hazardTags)).slice(0, 12) }
      : {}),
    ...(params.wenCategory ? { wenCategory: params.wenCategory } : {}),
    ...(typeof params.riskScore === 'number' ? { riskScore: params.riskScore } : {}),
    ...(params.commitSha?.trim() ? { commitSha: params.commitSha.trim() } : {}),
    ...(typeof params.verifiedDiff === 'boolean' ? { verifiedDiff: params.verifiedDiff } : {}),
    harvestedIntoSelf: Boolean(params.harvestedIntoSelf),
  };

  // External knowledge stays strictly in external-insights.json.
  // Mutation history is only written when an actual local mutation occurs.
  saveExternalInsights([entry, ...existing], projectRoot);

  return entry;
}

export function markInsightsHarvested(ids: string[], projectRoot = process.cwd()): number {
  if (!ids || ids.length === 0) return 0;
  const idSet = new Set(ids);
  const existing = loadExternalInsights(projectRoot);
  let updated = 0;
  const next = existing.map((item) => {
    if (idSet.has(item.id) && !item.harvestedIntoSelf) {
      updated += 1;
      return { ...item, harvestedIntoSelf: true };
    }
    return item;
  });
  if (updated > 0) {
    saveExternalInsights(next, projectRoot);
  }
  return updated;
}

export function getExternalInsightsSummary(projectRoot = process.cwd()): {
  totalInsights: number;
  unharvestedCount: number;
  harvestedIntoSelfCount: number;
  sourceRepos: string[];
  recentInsights: ExternalRepoInsight[];
} {
  const entries = loadExternalInsights(projectRoot);
  const sourceRepos = Array.from(new Set(entries.map((e) => e.sourceRepo))).slice(0, 12);
  const unharvestedCount = entries.filter((e) => !e.harvestedIntoSelf).length;
  const harvestedIntoSelfCount = entries.filter((e) => e.harvestedIntoSelf).length;
  return {
    totalInsights: entries.length,
    unharvestedCount,
    harvestedIntoSelfCount,
    sourceRepos,
    recentInsights: entries.slice(0, 10),
  };
}

export function formatCrossRepoLearningContext(projectRoot = process.cwd()): string {
  const entries = loadExternalInsights(projectRoot);
  if (entries.length === 0) return '';

  const prioritized = [
    ...entries.filter((e) => !e.harvestedIntoSelf),
    ...entries.filter((e) => e.harvestedIntoSelf),
  ].slice(0, 10);

  const lines: string[] = [
    'CROSS-REPOSITORY INSIGHTS HARVESTED (Apply these proven architectural patterns, performance upgrades, and reward-hacking / resource-seeking / replication defenses directly into Dalek Caan):',
  ];

  for (const item of prioritized) {
    const learned = item.patternsLearned.length > 0 ? `Patterns: ${item.patternsLearned.join('; ')}` : '';
    const hazards =
      item.hazardTags && item.hazardTags.length > 0 ? `HazardAudit: ${item.hazardTags.join(', ')}` : '';
    const neutralized =
      item.neutralizedPatterns.length > 0 ? `Defenses: ${item.neutralizedPatterns.join(', ')}` : '';
    const detail = [learned, hazards, neutralized, item.analysis.slice(0, 220)].filter(Boolean).join(' | ');
    lines.push(`- [${item.sourceRepo} -> ${item.filePath}] ${detail}`);
  }

  return lines.join('\n');
}
