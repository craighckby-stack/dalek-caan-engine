/**
 * V1 Safety System — Persistent Cross-Run Mutation History & Dependency Mapper
 * Stores bounded outcomes in `loop-state/mutation-history.json` (persisted on `loop-state` branch)
 * and extracts local caller/dependency context from `src/` so self-enhancement prompts learn
 * from past gate/typecheck failures and respect downstream callers.
 */

import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { analyzeAstComplexity, extractTsExportedSignatures, type AstComplexityReport } from '../dalek-brain';
import type {
  DgmEvaluationReport,
  DgmLineageNode,
  DgmLineageSummary,
  MutationApplicationStatus,
  MutationValidationStatus,
} from '../types';

export type MutationOutcomeStatus =
  | 'discovered'
  | 'harvested'
  | 'proposed'
  | 'applied'
  | 'validated'
  | 'improved'
  | 'regressed'
  | 'rejected'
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
  proposalMode?: string;
  analysis: string;
  reason?: string;
  patchCount?: number;
  nodeId?: string;
  parentId?: string;
  generation?: number;
  applicationStatus?: MutationApplicationStatus;
  validationStatus?: MutationValidationStatus;
  accuracyScore?: number | null;
  behaviouralScore?: number | null;
  regressionCount?: number;
  performanceDelta?: number | null;
  evaluationConfidence?: number;
  experimentId?: string;
  evaluationReport?: DgmEvaluationReport;
}

export interface ProposalModeStats {
  attempts: number;
  applied: number;
  failed: number;
  improved: number;
  successRate: number;
  improvementRate: number;
}

/** Aggregates per-proposal-mode mutation outcomes so mode selection can favor measured improvements. */
export function computeProposalModeStats(
  entries: MutationHistoryEntry[]
): Record<string, ProposalModeStats> {
  const stats: Record<string, ProposalModeStats> = {};
  for (const entry of entries) {
    const mode = entry.proposalMode?.trim();
    if (!mode) continue;
    if (!stats[mode]) {
      stats[mode] = { attempts: 0, applied: 0, failed: 0, improved: 0, successRate: 0, improvementRate: 0 };
    }
    const bucket = stats[mode];
    bucket.attempts += 1;
    if (entry.outcome === 'applied' || entry.outcome === 'validated' || entry.outcome === 'improved') {
      bucket.applied += 1;
    }
    if (entry.validationStatus === 'improved' || entry.outcome === 'improved') {
      bucket.improved += 1;
    }
    if (
      entry.outcome === 'patch-failed' ||
      entry.outcome === 'tsc-failed' ||
      entry.outcome === 'gate-blocked' ||
      entry.outcome === 'rejected' ||
      entry.outcome === 'regressed'
    ) {
      bucket.failed += 1;
    }
  }
  for (const bucket of Object.values(stats)) {
    bucket.successRate =
      bucket.attempts > 0 ? Number((bucket.applied / bucket.attempts).toFixed(4)) : 0;
    bucket.improvementRate =
      bucket.attempts > 0 ? Number((bucket.improved / bucket.attempts).toFixed(4)) : 0;
  }
  return stats;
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

function inferApplicationStatus(entry: MutationHistoryEntry): MutationApplicationStatus {
  if (entry.applicationStatus) return entry.applicationStatus;
  switch (entry.outcome) {
    case 'discovered':
      return 'discovered';
    case 'harvested':
      return 'harvested';
    case 'proposed':
      return 'proposed';
    case 'applied':
    case 'validated':
    case 'improved':
    case 'regressed':
      return 'applied';
    case 'rejected':
    case 'gate-blocked':
    case 'tsc-failed':
    case 'patch-failed':
    case 'no-op':
    case 'skipped':
    default:
      return 'rejected';
  }
}

function inferValidationStatus(entry: MutationHistoryEntry): MutationValidationStatus {
  if (entry.validationStatus) return entry.validationStatus;
  const bench = entry.evaluationReport?.behaviouralBenchmark;
  if (bench) return bench.validationStatus;
  if (entry.outcome === 'improved') return 'improved';
  if (entry.outcome === 'regressed') return 'regressed';
  if (entry.outcome === 'validated') return 'structurally-validated';
  if (entry.evaluationReport) {
    if (entry.evaluationReport.regressionSummary.regressions > 0) return 'regressed';
    if (entry.evaluationReport.isResolved) return 'structurally-validated';
    return 'unverified';
  }
  if (
    entry.outcome === 'gate-blocked' ||
    entry.outcome === 'tsc-failed' ||
    entry.outcome === 'patch-failed' ||
    entry.outcome === 'rejected'
  ) {
    return 'regressed';
  }
  // Legacy entries with outcome === 'applied' and NO evaluation report are honestly unverified.
  return 'unverified';
}

function resolveEvaluatedScore(entry: MutationHistoryEntry): number | null {
  if (typeof entry.behaviouralScore === 'number' && Number.isFinite(entry.behaviouralScore)) {
    return Math.max(0, Math.min(1, entry.behaviouralScore));
  }
  const bench = entry.evaluationReport?.behaviouralBenchmark;
  if (bench && bench.testCaseCount > 0) {
    return Math.max(0, Math.min(1, bench.functionalPassRate));
  }
  if (entry.evaluationReport) {
    if (typeof entry.evaluationReport.nodeScore === 'number' && Number.isFinite(entry.evaluationReport.nodeScore)) {
      return Math.max(0, Math.min(1, entry.evaluationReport.nodeScore));
    }
  }
  // Only honor an explicit caller-provided accuracyScore when backed by evaluation evidence
  // (prevents legacy hardcoded 0.85 applied writes from pretending to be proven improvements).
  if (
    typeof entry.accuracyScore === 'number' &&
    Number.isFinite(entry.accuracyScore) &&
    (entry.evaluationConfidence ?? 0) > 0
  ) {
    return Math.max(0, Math.min(1, entry.accuracyScore));
  }
  if (
    entry.outcome === 'gate-blocked' ||
    entry.outcome === 'tsc-failed' ||
    entry.outcome === 'patch-failed' ||
    entry.outcome === 'rejected' ||
    entry.outcome === 'regressed'
  ) {
    return 0;
  }
  return null;
}

function isExternalHarvestNode(node: Pick<DgmLineageNode, 'provider' | 'filePath' | 'outcome'>): boolean {
  if (node.outcome === 'harvested') return true;
  if (node.provider === 'Cross-Repo Harvest') return true;
  return /^[^/\s]+\/[^:\s]+:/.test(node.filePath);
}

function isProvenParentCandidate(node: DgmLineageNode): boolean {
  if (isExternalHarvestNode(node)) return false;
  if (node.accuracyScore === null) return false;
  if ((node.regressionCount ?? node.regressions) > 0) return false;
  if (
    node.outcome === 'gate-blocked' ||
    node.outcome === 'tsc-failed' ||
    node.outcome === 'patch-failed' ||
    node.outcome === 'rejected' ||
    node.outcome === 'regressed' ||
    node.outcome === 'no-op' ||
    node.outcome === 'skipped'
  ) {
    return false;
  }
  return (
    node.validationStatus === 'improved' ||
    node.validationStatus === 'behaviourally-validated' ||
    (node.validationStatus === 'structurally-validated' && node.isResolved)
  );
}

export function buildDgmLineageSummaryFromEntries(
  entries: MutationHistoryEntry[]
): DgmLineageSummary {
  if (entries.length === 0) {
    return {
      totalNodes: 0,
      maxGeneration: 0,
      resolvedNodes: 0,
      provenParents: 0,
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
      const applicationStatus = inferApplicationStatus(entry);
      const validationStatus = inferValidationStatus(entry);
      const accuracyScore = resolveEvaluatedScore(entry);
      const childrenCount = childrenCountByParent.get(nodeId) ?? 0;
      const selectionWeight =
        accuracyScore !== null ? computeDgmSelectionWeight(accuracyScore, childrenCount) : 0;
      const reg = entry.evaluationReport?.regressionSummary;
      const bench = entry.evaluationReport?.behaviouralBenchmark;
      const regressionCount =
        entry.regressionCount ?? bench?.regressionCount ?? reg?.regressions ?? 0;
      const behaviouralScore =
        typeof entry.behaviouralScore === 'number' && Number.isFinite(entry.behaviouralScore)
          ? entry.behaviouralScore
          : bench && bench.testCaseCount > 0
            ? bench.functionalPassRate
            : null;
      const performanceDelta =
        typeof entry.performanceDelta === 'number' && Number.isFinite(entry.performanceDelta)
          ? entry.performanceDelta
          : bench && bench.baselineExecutionMs > 0
            ? Number((bench.executionTimeMs - bench.baselineExecutionMs).toFixed(4))
            : null;
      const evaluationConfidence =
        typeof entry.evaluationConfidence === 'number' && Number.isFinite(entry.evaluationConfidence)
          ? entry.evaluationConfidence
          : bench && bench.testCaseCount > 0
            ? 1
            : entry.evaluationReport
              ? 0.5
              : 0;
      const isResolved =
        validationStatus === 'improved' ||
        validationStatus === 'behaviourally-validated' ||
        Boolean(entry.evaluationReport?.isResolved);

      return {
        nodeId,
        parentId,
        generation,
        timestamp: entry.timestamp,
        filePath: entry.filePath,
        outcome: entry.outcome,
        provider: entry.provider,
        applicationStatus,
        validationStatus,
        accuracyScore,
        behaviouralScore,
        regressionCount,
        performanceDelta,
        evaluationConfidence,
        childrenCount,
        selectionWeight,
        isResolved,
        passToPass: reg?.passToPass ?? 0,
        failToPass: reg?.failToPass ?? 0,
        regressions: regressionCount,
      };
    }
  );

  const newestFirst = [...nodes].reverse();
  const resolvedNodesList = newestFirst.filter((n) => n.isResolved);
  const provenParentsList = newestFirst.filter(isProvenParentCandidate);
  const sortedParents = [...provenParentsList].sort(
    (a, b) =>
      b.selectionWeight - a.selectionWeight ||
      (b.accuracyScore ?? -1) - (a.accuracyScore ?? -1)
  );

  const maxGeneration = nodes.reduce((max, n) => Math.max(max, n.generation), 0);
  const scoredNodes = nodes.filter((n) => n.accuracyScore !== null);
  const totalScore = scoredNodes.reduce((sum, n) => sum + (n.accuracyScore ?? 0), 0);
  const meanScore =
    scoredNodes.length > 0 ? Number((totalScore / scoredNodes.length).toFixed(4)) : 0;

  return {
    totalNodes: nodes.length,
    maxGeneration,
    resolvedNodes: resolvedNodesList.length,
    provenParents: provenParentsList.length,
    meanScore,
    recommendedParentId: sortedParents[0]?.nodeId || 'initial',
    topParents: sortedParents.slice(0, 3).map((p) => ({
      nodeId: p.nodeId,
      filePath: p.filePath,
      generation: p.generation,
      accuracyScore: p.accuracyScore,
      validationStatus: p.validationStatus,
      childrenCount: p.childrenCount,
      selectionWeight: p.selectionWeight,
    })),
    recentNodes: newestFirst.slice(0, 8),
  };
}

function resolveHistoryPath(projectRoot = process.cwd()): string {
  const envOverride = process.env.DALEK_MUTATION_HISTORY_PATH?.trim();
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

  const baseEntry: MutationHistoryEntry = {
    ...entry,
    timestamp: entry.timestamp || new Date().toISOString(),
  };
  const applicationStatus = inferApplicationStatus(baseEntry);
  const validationStatus = inferValidationStatus(baseEntry);
  const accuracyScore = resolveEvaluatedScore(baseEntry);
  const bench = entry.evaluationReport?.behaviouralBenchmark;
  const reg = entry.evaluationReport?.regressionSummary;
  const regressionCount =
    entry.regressionCount ?? bench?.regressionCount ?? reg?.regressions ?? 0;
  const evaluationConfidence =
    typeof entry.evaluationConfidence === 'number' && Number.isFinite(entry.evaluationConfidence)
      ? entry.evaluationConfidence
      : bench && bench.testCaseCount > 0
        ? 1
        : entry.evaluationReport
          ? 0.5
          : 0;

  const clean: MutationHistoryEntry = {
    timestamp: baseEntry.timestamp,
    filePath: entry.filePath,
    outcome: entry.outcome,
    provider: entry.provider,
    mutationMode: entry.mutationMode,
    ...(entry.proposalMode?.trim() ? { proposalMode: entry.proposalMode.trim() } : {}),
    analysis: (entry.analysis || '').slice(0, 220),
    nodeId,
    parentId: resolvedParentId,
    generation,
    applicationStatus,
    validationStatus,
    accuracyScore,
    regressionCount,
    evaluationConfidence,
    ...(typeof entry.behaviouralScore === 'number' ? { behaviouralScore: entry.behaviouralScore } : {}),
    ...(typeof entry.performanceDelta === 'number' ? { performanceDelta: entry.performanceDelta } : {}),
    ...(entry.experimentId ? { experimentId: entry.experimentId } : {}),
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

function resolveLocalModulePath(
  fromRelFile: string,
  specifier: string,
  knownSrcSet: Set<string>
): string | null {
  let candidateBase: string | null = null;
  if (specifier.startsWith('@/')) {
    candidateBase = `src/${specifier.slice(2)}`;
  } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const fromDir = path.posix.dirname(fromRelFile.replace(/\\/g, '/'));
    candidateBase = path.posix.normalize(path.posix.join(fromDir, specifier));
  }
  if (!candidateBase) return null;

  const cleanBase = candidateBase.replace(/\/+$/, '');
  const candidates = [
    cleanBase,
    `${cleanBase}.ts`,
    `${cleanBase}.tsx`,
    `${cleanBase}.js`,
    `${cleanBase}.jsx`,
    `${cleanBase}/index.ts`,
    `${cleanBase}/index.tsx`,
  ];
  for (const c of candidates) {
    if (knownSrcSet.has(c)) return c;
  }
  return null;
}

interface ParsedImportInfo {
  specifier: string;
  bindings: string[];
  isTypeOnly: boolean;
}

function extractLocalImportSpecifiers(filePath: string, code: string): ParsedImportInfo[] {
  const kind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, false, kind);
  const imports: ParsedImportInfo[] = [];

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const specifier = stmt.moduleSpecifier.text;
      const bindings: string[] = [];
      const clause = stmt.importClause;
      const isTypeOnly = Boolean(clause?.isTypeOnly);
      if (clause?.name) bindings.push(clause.name.text);
      if (clause?.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          bindings.push(`* as ${clause.namedBindings.name.text}`);
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            bindings.push(el.name.text);
          }
        }
      }
      imports.push({ specifier, bindings, isTypeOnly });
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      imports.push({
        specifier: stmt.moduleSpecifier.text,
        bindings: ['re-export'],
        isTypeOnly: Boolean(stmt.isTypeOnly),
      });
    }
  }
  return imports;
}

export interface UpstreamDependencyContract {
  filePath: string;
  specifier: string;
  bindings: string[];
  exportedSignatures: string[];
}

export interface ArchitecturalImpactSummary {
  targetFile: string;
  fanIn: number;
  fanOut: number;
  directCallers: string[];
  transitiveCallers: string[];
  upstreamDependencies: UpstreamDependencyContract[];
  astComplexity: AstComplexityReport | null;
}

/**
 * Builds cross-file caller/callee topology, upstream exported contracts, 2-hop dependents,
 * and TypeScript AST complexity metrics for a repository module.
 */
export function summarizeArchitecturalImpact(
  projectRoot: string,
  targetFile: string
): ArchitecturalImpactSummary {
  const normalizedTarget = targetFile.replace(/\\/g, '/').replace(/^\.\//, '');
  const allSrc = collectSrcFiles(projectRoot);
  const srcSet = new Set(allSrc);
  const absTarget = path.join(projectRoot, normalizedTarget);

  if (allSrc.length === 0) {
    let targetAst: AstComplexityReport | null = null;
    if (fs.existsSync(absTarget)) {
      try {
        targetAst = analyzeAstComplexity(normalizedTarget, fs.readFileSync(absTarget, 'utf8'));
      } catch {
        targetAst = null;
      }
    }
    return {
      targetFile: normalizedTarget,
      fanIn: 0,
      fanOut: 0,
      directCallers: [],
      transitiveCallers: [],
      upstreamDependencies: [],
      astComplexity: targetAst,
    };
  }

  const fileCache = new Map<string, string>();
  const outgoingMap = new Map<string, ParsedImportInfo[]>();
  const reverseCallers = new Map<string, Set<string>>();

  for (const rel of allSrc) {
    reverseCallers.set(rel, new Set());
  }

  for (const rel of allSrc) {
    try {
      const content = fs.readFileSync(path.join(projectRoot, rel), 'utf8');
      fileCache.set(rel, content);
      const parsed = extractLocalImportSpecifiers(rel, content);
      outgoingMap.set(rel, parsed);
      for (const imp of parsed) {
        const resolved = resolveLocalModulePath(rel, imp.specifier, srcSet);
        if (resolved && resolved !== rel) {
          reverseCallers.get(resolved)?.add(rel);
        }
      }
    } catch {
      // Ignore unreadable file
    }
  }

  // Also ensure targetFile outside collected list is read if present
  if (!fileCache.has(normalizedTarget) && fs.existsSync(absTarget)) {
    try {
      const content = fs.readFileSync(absTarget, 'utf8');
      fileCache.set(normalizedTarget, content);
      outgoingMap.set(normalizedTarget, extractLocalImportSpecifiers(normalizedTarget, content));
    } catch {
      // Ignore unreadable target
    }
  }

  const { aliasPath, stemNoExt } = normalizeTargetSpecifier(normalizedTarget);
  const directCallerSet = new Set<string>(reverseCallers.get(normalizedTarget) || []);
  for (const rel of allSrc) {
    if (rel === normalizedTarget || directCallerSet.has(rel)) continue;
    const content = fileCache.get(rel);
    if (!content) continue;
    if (
      content.includes(`'${aliasPath}'`) ||
      content.includes(`"${aliasPath}"`) ||
      content.includes(`/${stemNoExt}'`) ||
      content.includes(`/${stemNoExt}"`)
    ) {
      directCallerSet.add(rel);
    }
  }

  const directCallers = [...directCallerSet].sort();
  const transitiveSet = new Set<string>();
  for (const caller of directCallers) {
    const hop2 = reverseCallers.get(caller);
    if (!hop2) continue;
    for (const c2 of hop2) {
      if (c2 !== normalizedTarget && !directCallerSet.has(c2)) {
        transitiveSet.add(c2);
      }
    }
  }
  const transitiveCallers = [...transitiveSet].sort();

  const targetImports = outgoingMap.get(normalizedTarget) || [];
  const upstreamDependencies: UpstreamDependencyContract[] = [];
  const seenUp = new Set<string>();
  for (const imp of targetImports) {
    const resolved = resolveLocalModulePath(normalizedTarget, imp.specifier, srcSet);
    if (!resolved || seenUp.has(resolved)) continue;
    seenUp.add(resolved);
    const upContent = fileCache.get(resolved) || '';
    const exportedSignatures = upContent
      ? extractTsExportedSignatures(resolved, upContent, 5)
      : [];
    upstreamDependencies.push({
      filePath: resolved,
      specifier: imp.specifier,
      bindings: imp.bindings.slice(0, 6),
      exportedSignatures,
    });
  }

  const targetContent = fileCache.get(normalizedTarget);
  const astComplexity = targetContent ? analyzeAstComplexity(normalizedTarget, targetContent) : null;

  return {
    targetFile: normalizedTarget,
    fanIn: directCallers.length,
    fanOut: targetImports.length,
    directCallers,
    transitiveCallers,
    upstreamDependencies,
    astComplexity,
  };
}

export function buildLocalDependencyContext(projectRoot: string, targetFile: string): string {
  const normalizedTarget = targetFile.replace(/\\/g, '/').replace(/^\.\//, '');
  const absTarget = path.join(projectRoot, normalizedTarget);

  let outgoingImports: string[] = [];
  if (fs.existsSync(absTarget)) {
    try {
      const code = fs.readFileSync(absTarget, 'utf8');
      const parsed = extractLocalImportSpecifiers(normalizedTarget, code);
      outgoingImports = [...new Set(parsed.map((p) => p.specifier))].slice(0, 12);
    } catch {
      outgoingImports = [];
    }
  }

  const arch = summarizeArchitecturalImpact(projectRoot, normalizedTarget);
  const parts: string[] = [];

  if (outgoingImports.length > 0) {
    parts.push(`IMPORTS USED BY ${normalizedTarget}: ${outgoingImports.join(', ')}`);
  }

  if (arch.upstreamDependencies.length > 0) {
    const contractLines = arch.upstreamDependencies.slice(0, 6).map((dep) => {
      const used = dep.bindings.length > 0 ? ` imports [${dep.bindings.join(', ')}]` : '';
      const sigs =
        dep.exportedSignatures.length > 0
          ? ` => exports: ${dep.exportedSignatures.slice(0, 4).join(' | ')}`
          : '';
      return `- ${dep.filePath}${used}${sigs}`;
    });
    parts.push(`UPSTREAM DEPENDENCY CONTRACTS (REUSE EXISTING APIS):\n${contractLines.join('\n')}`);
  }

  if (arch.directCallers.length > 0) {
    parts.push(
      `DOWNSTREAM CALLERS IMPORTING THIS MODULE (DO NOT BREAK THEIR CONTRACTS): ${arch.directCallers.slice(0, 12).join(', ')}`
    );
  }

  if (arch.transitiveCallers.length > 0) {
    parts.push(
      `TRANSITIVE 2-HOP DEPENDENTS: ${arch.transitiveCallers.slice(0, 10).join(', ')}`
    );
  }

  if (arch.astComplexity) {
    const ast = arch.astComplexity;
    const hotspotStr =
      ast.hotspots.length > 0
        ? ` | hotspots: ${ast.hotspots
            .slice(0, 3)
            .map((h) => `${h.name}(CC=${h.cyclomaticComplexity}, depth=${h.maxNestingDepth})`)
            .join(', ')}`
        : '';
    const hints: string[] = [];
    if (arch.fanIn >= 3) {
      hints.push('high fan-in hub module: preserve all exported signatures & backward compatibility');
    }
    if (ast.moduleCyclomaticComplexity >= 12 || ast.maxFunctionComplexity >= 10) {
      hints.push('high cyclomatic complexity: extract cohesive pure helpers or early returns');
    }
    if (ast.maxNestingDepth >= 4) {
      hints.push('deep nesting: flatten with guard clauses');
    }
    parts.push(
      `ARCHITECTURAL COUPLING & AST HOTSPOTS: fanIn=${arch.fanIn}, fanOut=${arch.fanOut}, AST CC=${ast.moduleCyclomaticComplexity}, maxFnCC=${ast.maxFunctionComplexity}, maxDepth=${ast.maxNestingDepth}, typeCov=${Math.round(ast.typeCoverageRatio * 100)}%${hotspotStr}${hints.length > 0 ? ` | guidance: ${hints.join('; ')}` : ''}`
    );
  }

  return parts.join('\n');
}
