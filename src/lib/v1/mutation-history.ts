/**
 * V1 Safety System — Persistent Cross-Run Mutation History & Dependency Mapper
 * Stores bounded outcomes in `loop-state/mutation-history.json` (persisted on `loop-state` branch)
 * and extracts local caller/dependency context from `src/` so self-enhancement prompts learn
 * from past gate/typecheck failures and respect downstream callers.
 */

import fs from 'fs';
import path from 'path';
import type {
  DgmEvaluationReport,
  DgmLineageNode,
  DgmLineageSummary,
} from '../types';

export type MutationOutcomeStatus =
  | 'applied'
  | 'gate-blocked'
  | 'tsc-failed'
  | 'patch-failed'
  | 'no-op'
  | 'skipped';

export interface MutationHistoryEntry {
  timestamp: string;
  filePath: string;
  outcome: MutationOutcomeStatus;
  provider: string;
  mutationMode: 'full-rewrite' | 'surgical-patch';
  analysis: string;
  reason?: string;
  patchCount?: number;
  nodeId?: string;
  parentId?: string;
  generation?: number;
  accuracyScore?: number;
  evaluationReport?: DgmEvaluationReport;
}

const MAX_HISTORY_ENTRIES = 120;

/**
 * DGM `score_child_prop` parent selection weight:
 * balances sigmoid(performance) with novelty exploration bonus 1 / (1 + childrenCount).
 */
export function computeDgmSelectionWeight(
  accuracyScore: number,
  childrenCount: number
): number {
  const clampedScore = Number.isFinite(accuracyScore)
    ? Math.max(0, Math.min(1, accuracyScore))
    : 0;
  const safeChildren = Number.isFinite(childrenCount) ? Math.max(0, childrenCount) : 0;
  const performanceWeight = 1 / (1 + Math.exp(-10 * (clampedScore - 0.5)));
  const noveltyWeight = 1 / (1 + safeChildren);
  return Number((performanceWeight * noveltyWeight).toFixed(6));
}

function defaultAccuracyForOutcome(entry: MutationHistoryEntry): number {
  if (typeof entry.accuracyScore === 'number' && Number.isFinite(entry.accuracyScore)) {
    return Math.max(0, Math.min(1, entry.accuracyScore));
  }
  if (
    entry.evaluationReport &&
    typeof entry.evaluationReport.nodeScore === 'number' &&
    Number.isFinite(entry.evaluationReport.nodeScore)
  ) {
    return Math.max(0, Math.min(1, entry.evaluationReport.nodeScore));
  }
  switch (entry.outcome) {
    case 'applied':
      return 0.85;
    case 'no-op':
      return 0.35;
    case 'skipped':
      return 0.3;
    case 'patch-failed':
    case 'gate-blocked':
    case 'tsc-failed':
    default:
      return 0.15;
  }
}

export function buildDgmLineageSummaryFromEntries(
  entries: MutationHistoryEntry[]
): DgmLineageSummary {
  if (entries.length === 0) {
    return {
      totalNodes: 0,
      maxGeneration: 0,
      resolvedNodes: 0,
      meanScore: 0,
      recommendedParentId: 'initial',
      topParents: [],
      recentNodes: [],
    };
  }

  // Chronological oldest -> newest for consistent generation resolution
  const chronological = [...entries].reverse();
  const childrenCountByParent = new Map<string, number>();
  const resolvedGenById = new Map<string, number>();
  resolvedGenById.set('initial', 0);

  const normalized = chronological.map((entry, idx) => {
    const nodeId = entry.nodeId || `legacy_node_${idx + 1}`;
    const parentId = entry.parentId || 'initial';
    const parentGen = resolvedGenById.get(parentId) ?? 0;
    const generation =
      typeof entry.generation === 'number' && Number.isFinite(entry.generation)
        ? Math.max(1, Math.floor(entry.generation))
        : parentGen + 1;
    resolvedGenById.set(nodeId, generation);
    childrenCountByParent.set(parentId, (childrenCountByParent.get(parentId) ?? 0) + 1);
    return { entry, nodeId, parentId, generation };
  });

  const nodes: DgmLineageNode[] = normalized.map(
    ({ entry, nodeId, parentId, generation }) => {
      const accuracyScore = defaultAccuracyForOutcome(entry);
      const childrenCount = childrenCountByParent.get(nodeId) ?? 0;
      const selectionWeight = computeDgmSelectionWeight(accuracyScore, childrenCount);
      const reg = entry.evaluationReport?.regressionSummary;
      const isResolved =
        entry.evaluationReport?.isResolved ?? entry.outcome === 'applied';

      return {
        nodeId,
        parentId,
        generation,
        timestamp: entry.timestamp,
        filePath: entry.filePath,
        outcome: entry.outcome,
        provider: entry.provider,
        accuracyScore,
        childrenCount,
        selectionWeight,
        isResolved,
        passToPass: reg?.passToPass ?? 0,
        failToPass: reg?.failToPass ?? 0,
        regressions: reg?.regressions ?? 0,
      };
    }
  );

  const newestFirst = [...nodes].reverse();
  const resolvedNodesList = newestFirst.filter((n) => n.isResolved);
  const candidateParents = resolvedNodesList.length > 0 ? resolvedNodesList : newestFirst;
  const sortedParents = [...candidateParents].sort(
    (a, b) => b.selectionWeight - a.selectionWeight || b.accuracyScore - a.accuracyScore
  );

  const maxGeneration = nodes.reduce((max, n) => Math.max(max, n.generation), 0);
  const totalScore = nodes.reduce((sum, n) => sum + n.accuracyScore, 0);
  const meanScore =
    nodes.length > 0 ? Number((totalScore / nodes.length).toFixed(4)) : 0;

  return {
    totalNodes: nodes.length,
    maxGeneration,
    resolvedNodes: resolvedNodesList.length,
    meanScore,
    recommendedParentId: sortedParents[0]?.nodeId || 'initial',
    topParents: sortedParents.slice(0, 3).map((p) => ({
      nodeId: p.nodeId,
      filePath: p.filePath,
      generation: p.generation,
      accuracyScore: p.accuracyScore,
      childrenCount: p.childrenCount,
      selectionWeight: p.selectionWeight,
    })),
    recentNodes: newestFirst.slice(0, 8),
  };
}

function resolveHistoryPath(projectRoot = process.cwd()): string {
  const envOverride = process.env.DARLEK_MUTATION_HISTORY_PATH?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  return path.join(projectRoot, 'loop-state', 'mutation-history.json');
}

/** Evaluates loadMutationHistory cleanly within mutation-history.ts. */
export function loadMutationHistory(projectRoot = process.cwd()): MutationHistoryEntry[] {
  const histPath = resolveHistoryPath(projectRoot);
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ histPath)) return [];
    const rawData = fs.readFileSync(/*turbopackIgnore: true*/ histPath, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch (e) {
      console.error(`[MutationHistory] Failed to parse JSON from ${histPath}:`, e instanceof Error ? e.message : String(e));
      return [];
    }

    if (!Array.isArray(parsed)) {
      console.error(`[MutationHistory] File ${histPath} does not contain a valid array. Expected array, got ${typeof parsed}.`);
      return [];
    }

    // Use a direct type guard for stricter runtime checking based on the interface
    return (parsed as unknown[]).filter(
      (item): item is MutationHistoryEntry =>
        item !== null && typeof item === 'object' &&
        'timestamp' in item && 'filePath' in item &&
        'outcome' in item && typeof item.outcome === 'string'
    );

  } catch (error) {
    // Log error contextually but fail safely by returning empty array.
    console.error(`[MutationHistory] Critical error loading or parsing history from ${histPath}:`, error instanceof Error ? error.message : String(error));
    return [];
  }
}

export function getDgmLineageSummary(projectRoot = process.cwd()): DgmLineageSummary {
  return buildDgmLineageSummaryFromEntries(loadMutationHistory(projectRoot));
}

export function recordMutationOutcome(
  entry: Omit<MutationHistoryEntry, 'timestamp'> & { timestamp?: string },
  projectRoot = process.cwd()
): MutationHistoryEntry {
  const histPath = resolveHistoryPath(projectRoot);
  const existing = loadMutationHistory(projectRoot);
  const lineage = buildDgmLineageSummaryFromEntries(existing);

  const resolvedParentId =
    entry.parentId?.trim() ||
    existing.find((h) => h.filePath === entry.filePath && h.outcome === 'applied' && h.nodeId)?.nodeId ||
    lineage.recommendedParentId ||
    'initial';

  const parentNode = lineage.recentNodes.find((n) => n.nodeId === resolvedParentId);
  const parentGen = parentNode
    ? parentNode.generation
    : existing.find((h) => h.nodeId === resolvedParentId)?.generation ?? 0;

  const generation =
    typeof entry.generation === 'number' && Number.isFinite(entry.generation)
      ? Math.max(1, Math.floor(entry.generation))
      : resolvedParentId === 'initial'
        ? 1
        : parentGen + 1;

  const nodeId =
    entry.nodeId?.trim() ||
    `node_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const accuracyScore =
    typeof entry.accuracyScore === 'number' && Number.isFinite(entry.accuracyScore)
      ? Math.max(0, Math.min(1, entry.accuracyScore))
      : entry.evaluationReport
        ? entry.evaluationReport.nodeScore
        : defaultAccuracyForOutcome({
            ...entry,
            timestamp: entry.timestamp || new Date().toISOString(),
          });

  const clean: MutationHistoryEntry = {
    timestamp: entry.timestamp || new Date().toISOString(),
    filePath: entry.filePath,
    outcome: entry.outcome,
    provider: entry.provider,
    mutationMode: entry.mutationMode,
    analysis: (entry.analysis || '').slice(0, 220),
    nodeId,
    parentId: resolvedParentId,
    generation,
    accuracyScore,
    ...(entry.reason ? { reason: entry.reason.slice(0, 260) } : {}),
    ...(typeof entry.patchCount === 'number' ? { patchCount: entry.patchCount } : {}),
    ...(entry.evaluationReport ? { evaluationReport: entry.evaluationReport } : {}),
  };

  const next = [clean, ...existing].slice(0, MAX_HISTORY_ENTRIES);
  try {
    fs.mkdirSync(path.dirname(histPath), { recursive: true });
    const tmpPath = `${histPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, histPath);
  } catch (err) {
    console.warn('[V1 MutationHistory] Failed to persist history:', err instanceof Error ? err.message : String(err));
  }

  return clean;
}

export function formatMutationLearningContext(
  targetFile: string,
  projectRoot = process.cwd()
): string {
  const history = loadMutationHistory(projectRoot);
  if (history.length === 0) return '';

  const lineage = buildDgmLineageSummaryFromEntries(history);
  const forTarget = history.filter((h) => h.filePath === targetFile).slice(0, 4);
  const recentFailures = history
    .filter((h) => h.outcome === 'gate-blocked' || h.outcome === 'tsc-failed' || h.outcome === 'patch-failed')
    .slice(0, 3);

  const lines: string[] = [];
  if (lineage.totalNodes > 0) {
    lines.push(
      `DGM LINEAGE ARCHIVE: ${lineage.totalNodes} node(s), max generation=${lineage.maxGeneration}, resolved=${lineage.resolvedNodes}, recommended parent=${lineage.recommendedParentId}`
    );
  }
  if (forTarget.length > 0) {
    lines.push('RECENT HISTORY FOR THIS FILE:');
    for (const h of forTarget) {
      const regNote = h.evaluationReport
        ? ` [P2P:${h.evaluationReport.regressionSummary.passToPass} F2P:${h.evaluationReport.regressionSummary.failToPass} REG:${h.evaluationReport.regressionSummary.regressions}]`
        : '';
      lines.push(
        `- [${h.outcome.toUpperCase()} gen=${h.generation ?? 1} via ${h.provider}]${regNote} ${h.analysis}${h.reason ? ` (Reason: ${h.reason})` : ''}`
      );
    }
  }
  if (recentFailures.length > 0) {
    lines.push('RECENT PITFALLS TO AVOID ACROSS REPOSITORY:');
    for (const h of recentFailures) {
      lines.push(`- ${h.filePath} [${h.outcome}]: ${h.reason || h.analysis}`);
    }
  }

  return lines.join('\n');
}

function collectSrcFiles(projectRoot: string): string[] {
  const srcRoot = path.join(projectRoot, 'src');
  if (!fs.existsSync(srcRoot)) return [];
  const results: string[] = [];

  function walk(dirAbs: string, relBase: string) {
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true });
    for (const entry of entries) {
      const nextRel = path.posix.join(relBase, entry.name);
      const nextAbs = path.join(dirAbs, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        walk(nextAbs, nextRel);
      } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
        results.push(nextRel);
      }
    }
  }

  walk(srcRoot, 'src');
  return results;
}

function normalizeTargetSpecifier(relPath: string): { aliasPath: string; stemNoExt: string } {
  const clean = relPath.replace(/\\/g, '/').replace(/\.(?:tsx?|jsx?)$/, '');
  const aliasPath = clean.startsWith('src/') ? `@/${clean.slice(4)}` : clean;
  return { aliasPath, stemNoExt: clean.split('/').pop() || clean };
}

export function buildLocalDependencyContext(projectRoot: string, targetFile: string): string {
  const allSrc = collectSrcFiles(projectRoot);
  if (allSrc.length === 0) return '';

  const normalizedTarget = targetFile.replace(/\\/g, '/');
  const { aliasPath, stemNoExt } = normalizeTargetSpecifier(normalizedTarget);
  const absTarget = path.join(projectRoot, normalizedTarget);

  let outgoingImports: string[] = [];
  if (fs.existsSync(absTarget)) {
    const code = fs.readFileSync(absTarget, 'utf8');
    const re = /^\s*import\s+.+?from\s+['"]([^'"]+)['"]/gm;
    const found = new Set<string>();
    let m: RegExpExecArray | null;
    while ((m = re.exec(code)) !== null) {
      if (m[1]) found.add(m[1]);
    }
    outgoingImports = [...found].slice(0, 12);
  }

  const callers: string[] = [];
  for (const rel of allSrc) {
    if (rel === normalizedTarget) continue;
    try {
      const content = fs.readFileSync(path.join(projectRoot, rel), 'utf8');
      if (
        content.includes(`'${aliasPath}'`) ||
        content.includes(`"${aliasPath}"`) ||
        content.includes(`/${stemNoExt}'`) ||
        content.includes(`/${stemNoExt}"`)
      ) {
        callers.push(rel);
      }
    } catch {
      // Ignore unreadable file
    }
    if (callers.length >= 12) break;
  }

  const parts: string[] = [];
  if (outgoingImports.length > 0) {
    parts.push(`IMPORTS USED BY ${normalizedTarget}: ${outgoingImports.join(', ')}`);
  }
  if (callers.length > 0) {
    parts.push(`DOWNSTREAM CALLERS IMPORTING THIS MODULE (DO NOT BREAK THEIR CONTRACTS): ${callers.join(', ')}`);
  }
  return parts.join('\n');
}
