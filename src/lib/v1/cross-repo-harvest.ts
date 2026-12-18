/**
 * V1 Cross-Repo Harvest & Self-Transfer Engine
 * Records validated mutations, architectural improvements, and neutralized wEn/security
 * patterns discovered while evolving external repositories (e.g. IBM/*, Microsoft/*, etc.)
 * into `loop-state/external-insights.json` and feeds them directly into local
 * self-enhancement cycles so external mutations upgrade the host system itself.
 */

import fs from 'fs';
import path from 'path';
import type { WenDisruptionCategory } from '@/lib/types';
import { recordMutationOutcome } from './mutation-history';

export type ExternalInsightOutcome =
  | 'applied-remote'
  | 'forked-applied'
  | 'readonly-harvested'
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
  neutralizedPatterns: string[];
  wenCategory?: WenDisruptionCategory;
  riskScore?: number;
  harvestedIntoSelf: boolean;
}

const MAX_EXTERNAL_INSIGHTS = 40;

function resolveInsightsPath(projectRoot = process.cwd()): string {
  const override = process.env.DARLEK_EXTERNAL_INSIGHTS_PATH?.trim();
  if (override) return path.resolve(override);
  return path.join(projectRoot, 'loop-state', 'external-insights.json');
}

export function extractMutationPatternsLearned(
  originalCode: string,
  proposedCode: string,
  analysis: string | undefined
): string[] {
  if (!analysis?.trim()) return []; // Fail fast if no analysis provided
const learned: string[] = [];
const orig = originalCode || '';
const prop = proposedCode || '';

  const checks: Array<{ label: string; gained: boolean }> = [
    {
      label: 'try/catch error boundary hardening',
      gained: /\btry\s*\{/.test(prop) && !/\btry\s*\{/.test(orig),
    },
    {
      label: 'AbortController / timeout resource cleanup',
      gained: 
        (/AbortController|clearTimeout/.test(prop) && !/AbortController|clearTimeout/.test(orig)) ||
        /timeout/i.test(analysis),
    },
    {
      label: 'null/finite/type guard validation',
      gained: 
        (/Number\.isFinite|typeof\s+\w+\s*===/i.test(prop) &&
          !/Number\.isFinite|typeof\s+\w+\s*===/i.test(orig)) ||
        /bound|null|validation|sanitiz/i.test(analysis),
    },
    {
      label: 'async resilience & fallback handling',
      gained: /\.catch\(|Promise\.allSettled/i.test(prop) && !/\.catch\(|Promise\.allSettled/i.test(orig),
    },
    {
      label: 'deterministic TypeScript narrowing',
      gained: /\bunknown\b|\bis\s+\w+/i.test(prop) && !/\bunknown\b|\bis\s+\w+/i.test(orig),
    },
  ];

  for (const c of checks) {
    if (c.gained) learned.push(c.label);
  }

  if (learned.length === 0 && analysis.trim()) {
    const cleanSentence = analysis
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    if (cleanSentence) learned.push(cleanSentence);
  }

  return Array.from(new Set(learned)).slice(0, 6);
}

export function loadExternalInsights(projectRoot = process.cwd()): ExternalRepoInsight[] {
  const filePath = resolveInsightsPath(projectRoot);
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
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
    wenCategory?: WenDisruptionCategory;
    riskScore?: number;
    harvestedIntoSelf?: boolean;
  },
  projectRoot = process.cwd()
): ExternalRepoInsight {
  const existing = loadExternalInsights(projectRoot);
  const patternsLearned = extractMutationPatternsLearned(
    params.originalCode || '',
    params.proposedCode || '',
    params.analysis || ''
  );

  const entry: ExternalRepoInsight = {
    id: `xr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    sourceRepo: params.sourceRepo.trim(),
    branch: params.branch.trim() || 'main',
    filePath: params.filePath.trim(),
    outcome: params.outcome,
    analysis: (params.analysis || '').replace(/\s+/g, ' ').trim().slice(0, 260),
    patternsLearned,
    neutralizedPatterns: Array.from(new Set(params.neutralizedPatterns || [])).slice(0, 10),
    ...(params.wenCategory ? { wenCategory: params.wenCategory } : {}),
    ...(typeof params.riskScore === 'number' ? { riskScore: params.riskScore } : {}),
    harvestedIntoSelf: Boolean(params.harvestedIntoSelf),
  };

  saveExternalInsights([entry, ...existing], projectRoot);

  // Also cross-pollinate persistent mutation history so self-enhance cycles learn from external work
  recordMutationOutcome(
    {
      filePath: `${entry.sourceRepo}:${entry.filePath}`,
      outcome: 'applied',
      provider: 'Cross-Repo Harvest',
      mutationMode: 'surgical-patch',
      analysis: `[${entry.sourceRepo}] ${entry.patternsLearned.join(', ') || entry.analysis}`.slice(0, 220),
    },
    projectRoot
  );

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
  ].slice(0, 6);

  const lines: string[] = [
    'CROSS-REPOSITORY INSIGHTS HARVESTED (Apply proven patterns & defenses from external repos to strengthen this file):',
  ];

  for (const item of prioritized) {
    const learned = item.patternsLearned.length > 0 ? `Patterns: ${item.patternsLearned.join('; ')}` : '';
    const neutralized =
      item.neutralizedPatterns.length > 0 ? `Defenses: ${item.neutralizedPatterns.join(', ')}` : '';
    const detail = [learned, neutralized, item.analysis.slice(0, 140)].filter(Boolean).join(' | ');
    lines.push(`- [${item.sourceRepo} -> ${item.filePath}] ${detail}`);
  }

  return lines.join('\n');
}
