/**
 * V1 Autonomous Self-Enhancement Engine
 * Shared by both `/api/self-enhance/status` and `scripts/run-autonomous-batch.ts` (GitHub Cron).
 *
 * Cycle pipeline:
 * 1. Run mandatory V1 Gate Integrity Probe (halts on drift before touching files)
 * 2. Check V1 SafetyState (safe-mode, crash-budget, dead-man touch)
 * 3. Enforce strict TypeScript/TSX `src/` candidate rules on both discovery and explicit targets
 * 4. Verify external LLM availability (NVIDIA NIM -> Gemini -> SDK; Dalek Brain restricted to analysis-only)
 * 5. Verify TypeScript compiler availability before any --apply mutation (fail-closed)
 * 6. Generate focused proposal with dependency/caller + historical failure context
 * 7. Run V1 Gate Chain under `self` policy (protected-files, mutation-guard, secret-scan, structural, full AST contracts)
 * 8. Differential `tsc --noEmit` + atomic write + persistent saturation/history/heartbeat
 */

import fs from 'fs';
import path from 'path';
import { callLlm, extractLlmKeys, hasExternalLlmConfigured } from '../llm-provider';
import { isProtectedPath, isScaffoldingProtectedPath } from './protected-files';
import { isSensitiveLocalPath } from '../github-validation';
import { BINARY_EXTENSIONS } from '../page-utils';
import { runGateChain, type GateChainResult } from './gate-runner';
import { runGateIntegrityProbe, type GateProbeReport } from './gate-integrity-probe';
import {
  buildDgmLineageSummaryFromEntries,
  buildLocalDependencyContext,
  computeDgmSelectionWeight,
  computeProposalModeStats,
  formatMutationLearningContext,
  getDgmLineageSummary,
  loadMutationHistory,
  recordMutationOutcome,
} from './mutation-history';
import { executeActiveResourceSeek } from './resource-seeker';
import { replicateSubstrateBundle } from './replication-ledger';
import { buildEvaluationReportV2 } from './evaluation-report';
import {
  checkBehaviouralSandboxEligibility,
  evaluateBehaviouralBenchmark,
  type BehaviouralTestCase,
} from './behavioural-evaluator';
import {
  applySurgicalPatches,
  extractPatchTargetWindow,
  parseLlmJsonResponse,
  stripThinkingTags,
  type SurgicalPatchHunk,
} from './surgical-patch';
import {
  collectTscDiagnostics,
  evaluateDifferentialTsc,
  type TscSnapshot,
} from './tsc-runner';
export { collectTscDiagnostics, type TscSnapshot };
import {
  isFileSaturated,
  isMutationSafeToRun,
  recordCrash,
  recordFileTouchResult,
  resetCrashClass,
} from './safety-state';
import { markHazardsPatched, recordHazardAttempt } from './hazard-ledger';
import { createV1CounterPatch } from './counter-patch';
import { saveCounterPatch } from './counter-patch-store';
import {
  buildWenDisruptionDirective,
  injectSyntheticWenDisruption,
  resolveWenCategory,
} from './wen-disruption';
import {
  formatCrossRepoLearningContext,
  loadExternalInsights,
  markInsightsHarvested,
} from './cross-repo-harvest';
import { autoPushChangesToGitHub } from './github-push-helper';
import { CUSTOM_ENGINEERING_DIRECTIVE } from '../default-prompts';
import {
  distillIntelligenceFromCycle,
  formatIntelligenceContext,
  getIntelligenceSummary,
  syncIntelligenceToBrainSubstrate,
} from './intelligence-store';
import type {
  BrainIntelligenceSummary,
  DgmEvaluationReport,
  DgmLineageSummary,
  MutationValidationStatus,
  V1CounterPatchSummary,
  WenDisruptionCategory,
} from '../types';

export interface HeartbeatRecord {
  timestamp: string;
  ok: boolean;
  cyclesRun: number;
  mutationsApplied: number;
  dryRun?: boolean;
  llmAvailable?: boolean;
  errorsCount?: number;
  provider?: string;
  summary: string;
}

export interface SelfEnhanceCycleResult {
  filePath: string;
  applied: boolean;
  dryRun: boolean;
  provider: string;
  mutationMode?: 'full-rewrite' | 'surgical-patch';
  patchCount?: number;
  analysis: string;
  gateResult?: GateChainResult;
  wenCategory?: WenDisruptionCategory;
  counterPatch?: V1CounterPatchSummary;
  savedPatchId?: string;
  implementedIntoSystem?: string[];
  evaluationReport?: DgmEvaluationReport;
  tournamentCandidatesEvaluated?: number;
  skippedReason?: string;
  error?: string;
  tscWarning?: string;
}

export interface SelfEnhanceBatchReport {
  ok: boolean;
  startedAt: string;
  finishedAt: string;
  cyclesAttempted: number;
  mutationsApplied: number;
  savedCounterPatchesCount?: number;
  tournamentCandidates?: number;
  dryRun: boolean;
  llmAvailable?: boolean;
  integrityProbe?: GateProbeReport;
  lineageSummary?: DgmLineageSummary;
  intelligenceSummary?: BrainIntelligenceSummary;
  blockedBySafety?: string;
  githubPushResult?: {
    success: boolean;
    commitSha?: string;
    pushedCount: number;
    error?: string;
  };
  results: SelfEnhanceCycleResult[];
}

const MAX_SINGLE_PASS_CHARS = 6000;
const MAX_SURGICAL_PATCH_CHARS = 350000;
const SKIPPED_WALK_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  '__pycache__',
  '.svn',
  'loop-state',
  'cache',
]);
const SKIPPED_LOCK_AND_LOG_FILES = new Set([
  '.ds_store',
  '.gitignore',
  'agents.md',
  'next-env.d.ts',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'dev.log',
]);

function getCandidateTier(relPath: string): number {
  const lower = relPath.toLowerCase();
  if (lower.startsWith('src/') && (lower.endsWith('.ts') || lower.endsWith('.tsx')) && !lower.endsWith('.d.ts')) {
    return 0;
  }
  if (lower.startsWith('src/')) {
    return 1;
  }
  if (lower.startsWith('scripts/')) {
    return 2;
  }
  return 3;
}

export function isEligibleAutonomousCandidate(
  projectRoot: string,
  rawPath: string
): { eligible: boolean; normalized: string; reason?: string } {
  const normalized = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!normalized) {
    return { eligible: false, normalized, reason: 'Target path is empty.' };
  }

  const segments = normalized.split('/');
  if (
    segments.some(
      (seg) => !seg || seg === '.' || seg === '..' || SKIPPED_WALK_DIRS.has(seg)
    )
  ) {
    return {
      eligible: false,
      normalized,
      reason: `Target "${normalized}" contains invalid or build/runtime vendor path segments.`,
    };
  }

  const baseLower = segments[segments.length - 1].toLowerCase();
  if (
    SKIPPED_LOCK_AND_LOG_FILES.has(baseLower) ||
    BINARY_EXTENSIONS.some((ext) => baseLower.endsWith(ext)) ||
    isSensitiveLocalPath(normalized)
  ) {
    return {
      eligible: false,
      normalized,
      reason: `Target "${normalized}" is a binary, lockfile, or local secret/database file.`,
    };
  }

  if (isProtectedPath(normalized) || isScaffoldingProtectedPath(normalized)) {
    return {
      eligible: false,
      normalized,
      reason: `Target "${normalized}" is protected under V1 policy.`,
    };
  }

  const rootResolved = path.resolve(projectRoot);
  const absTarget = path.resolve(rootResolved, normalized);
  if (!absTarget.startsWith(rootResolved + path.sep)) {
    return {
      eligible: false,
      normalized,
      reason: `Target "${normalized}" resolves outside project root.`,
    };
  }

  try {
    if (!fs.existsSync(absTarget) || !fs.statSync(absTarget).isFile()) {
      return {
        eligible: false,
        normalized,
        reason: `Target "${normalized}" does not exist as a file on disk.`,
      };
    }
  } catch {
    return {
      eligible: false,
      normalized,
      reason: `Target "${normalized}" could not be inspected on disk.`,
    };
  }

  return { eligible: true, normalized };
}

function listCandidateFiles(projectRoot: string): string[] {
  const seen = new Set<string>();
  const results: string[] = [];

  function walk(dirRel: string) {
    const abs = dirRel ? path.join(projectRoot, dirRel) : projectRoot;
    if (!fs.existsSync(abs)) return;
    const entries = fs.readdirSync(abs, { withFileTypes: true });
    for (const entry of entries) {
      const rel = dirRel ? path.posix.join(dirRel.replace(/\\/g, '/'), entry.name) : entry.name;
      if (entry.isDirectory()) {
        if (SKIPPED_WALK_DIRS.has(entry.name)) continue;
        walk(rel);
      } else if (entry.isFile()) {
        if (!seen.has(rel) && isEligibleAutonomousCandidate(projectRoot, rel).eligible) {
          seen.add(rel);
          results.push(rel);
        }
      }
    }
  }

  walk('');
  return results.sort((a, b) => {
    const tierDiff = getCandidateTier(a) - getCandidateTier(b);
    if (tierDiff !== 0) return tierDiff;
    return a.localeCompare(b);
  });
}

export function readHeartbeat(projectRoot = process.cwd()): HeartbeatRecord | null {
  const hbPath = path.join(projectRoot, 'loop-state', 'last-run.json');
  try {
    if (!fs.existsSync(hbPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(hbPath, 'utf8')) as Record<string, unknown>;
    if (typeof parsed.timestamp !== 'string' || typeof parsed.ok !== 'boolean') return null;
    return {
      timestamp: parsed.timestamp,
      ok: parsed.ok,
      cyclesRun: typeof parsed.cyclesRun === 'number' ? parsed.cyclesRun : 0,
      mutationsApplied: typeof parsed.mutationsApplied === 'number' ? parsed.mutationsApplied : 0,
      dryRun: typeof parsed.dryRun === 'boolean' ? parsed.dryRun : undefined,
      llmAvailable: typeof parsed.llmAvailable === 'boolean' ? parsed.llmAvailable : undefined,
      errorsCount: typeof parsed.errorsCount === 'number' ? parsed.errorsCount : undefined,
      provider: typeof parsed.provider === 'string' ? parsed.provider : undefined,
      summary: typeof parsed.summary === 'string' ? parsed.summary : '',
    };
  } catch {
    return null;
  }
}

export function writeHeartbeat(record: HeartbeatRecord, projectRoot = process.cwd()): void {
  const dir = path.join(projectRoot, 'loop-state');
  const hbPath = path.join(dir, 'last-run.json');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${hbPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, hbPath);
  } catch (err) {
    console.warn('[V1 Heartbeat] Could not write loop-state/last-run.json:', err instanceof Error ? err.message : String(err));
  }
}

function writeAtomic(absPath: string, content: string): void {
  const tmpPath = `${absPath}.v1tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, absPath);
}

const VALID_EXPORT_NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function sanitizeBehaviouralTestCases(raw: unknown): BehaviouralTestCase[] {
  if (!Array.isArray(raw)) return [];
  const out: BehaviouralTestCase[] = [];
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 80) : '';
    const exportName = typeof obj.exportName === 'string' ? obj.exportName.trim() : '';
    if (!name || !VALID_EXPORT_NAME_RE.test(exportName)) continue;
    if (!Array.isArray(obj.args) || obj.args.length > 8) continue;
    const tc: BehaviouralTestCase = {
      name,
      exportName,
      args: obj.args,
    };
    if ('expected' in obj && obj.expected !== undefined) {
      tc.expected = obj.expected;
    }
    if (typeof obj.expectThrows === 'boolean') {
      tc.expectThrows = obj.expectThrows;
    }
    if (typeof obj.iterations === 'number' && Number.isFinite(obj.iterations)) {
      tc.iterations = Math.max(1, Math.min(200, Math.floor(obj.iterations)));
    }
    out.push(tc);
  }
  return out;
}

function isEligibleForBehaviouralSandbox(code: string): boolean {
  return checkBehaviouralSandboxEligibility(code).eligible;
}

/**
 * Filters candidate test cases to ONLY those that pass on the unmodified baseline code.
 * This ensures LLM-generated tests serve as independent regression guards rather than
 * circular assertions tailored to pass the candidate rewrite.
 */
export function filterBaselinePassingTestCases(
  filePath: string,
  originalCode: string,
  candidates: BehaviouralTestCase[],
  projectRoot = process.cwd()
): BehaviouralTestCase[] {
  if (candidates.length === 0 || !isEligibleForBehaviouralSandbox(originalCode)) return [];
  const verified: BehaviouralTestCase[] = [];
  for (const tc of candidates) {
    const check = evaluateBehaviouralBenchmark({
      filePath,
      originalCode,
      proposedCode: originalCode,
      testCases: [tc],
      projectRoot,
    });
    if (check.testCaseCount === 1 && check.baselinePassRate === 1) {
      verified.push(tc);
    }
  }
  return verified;
}

function runSafeBehaviouralBenchmark(params: {
  filePath: string;
  originalCode: string;
  proposedCode: string;
  testCases: BehaviouralTestCase[];
  projectRoot?: string;
}) {
  const usableCases =
    params.testCases.length > 0 &&
    isEligibleForBehaviouralSandbox(params.originalCode) &&
    isEligibleForBehaviouralSandbox(params.proposedCode)
      ? params.testCases
      : [];
  const result = evaluateBehaviouralBenchmark({
    filePath: params.filePath,
    originalCode: params.originalCode,
    proposedCode: params.proposedCode,
    testCases: usableCases,
    projectRoot: params.projectRoot,
  });
  // If every sandbox case failed purely on missing external/sandbox module resolution, fall back to honest structural status.
  if (
    usableCases.length > 0 &&
    result.checks
      .filter((c) => c.name.startsWith('behaviour:'))
      .every(
        (c) =>
          c.baselineDetail.includes('require is not defined') ||
          c.candidateDetail.includes('require is not defined') ||
          c.baselineDetail.includes('Sandbox: module') ||
          c.candidateDetail.includes('Sandbox: module')
      )
  ) {
    return evaluateBehaviouralBenchmark({
      filePath: params.filePath,
      originalCode: params.originalCode,
      proposedCode: params.proposedCode,
      testCases: [],
      projectRoot: params.projectRoot,
    });
  }
  return result;
}

export interface TournamentCandidate {
  proposedCode: string;
  analysis: string;
  provider: string;
  proposalMode: string;
  patchCount: number;
  gateResult: GateChainResult;
  evaluationReport: DgmEvaluationReport;
}

const VALIDATION_RANK: Record<MutationValidationStatus, number> = {
  improved: 4,
  'behaviourally-validated': 3,
  'structurally-validated': 2,
  unverified: 1,
  regressed: 0,
};

export function scoreTournamentCandidate(candidate: TournamentCandidate): number {
  const bench = candidate.evaluationReport.behaviouralBenchmark;
  const cognitive = candidate.evaluationReport.cognitiveDelta ?? bench?.cognitiveDelta;
  const valStatus = bench?.validationStatus ?? 'unverified';
  const valRank = VALIDATION_RANK[valStatus] ?? 1;
  const regressions = candidate.evaluationReport.regressionSummary.regressions;
  const gatePassed = candidate.gateResult.passed ? 1 : 0;
  const gateScore = candidate.gateResult.overallScore;
  const failToPass = candidate.evaluationReport.regressionSummary.failToPass;
  const passRate = bench?.functionalPassRate ?? 0;
  const cognitiveBonus = cognitive
    ? (cognitive.improved ? 350 : 0) + cognitive.scoreDelta * 12 - cognitive.unusedSymbolsInserted.length * 180
    : 0;

  return (
    gatePassed * 10000 -
    regressions * 5000 +
    valRank * 1000 +
    passRate * 200 +
    failToPass * 25 +
    cognitiveBonus +
    gateScore
  );
}

export function rankTournamentCandidates<T extends TournamentCandidate>(candidates: T[]): T[] {
  return [...candidates].sort(
    (a, b) => scoreTournamentCandidate(b) - scoreTournamentCandidate(a)
  );
}

export async function runAutonomousSelfEnhanceBatch(options: {
  cycles?: number;
  tournamentCandidates?: number;
  stopAfterApplied?: number;
  deferGitHubPush?: boolean;
  commitMessage?: string;
  dryRun?: boolean;
  verifyTsc?: boolean;
  targetFile?: string;
  apiKeys?: unknown;
  projectRoot?: string;
  hallucinationLevel?: unknown;
  allowOfflineFallback?: boolean;
  bypassGateChain?: boolean;
  wenAdversarial?: boolean;
  wenVector?: string;
  targetOwner?: string;
  targetRepo?: string;
  targetBranch?: string;
  onBeforeApply?: (filePath: string, originalContent: string) => void;
}): Promise<SelfEnhanceBatchReport> {
  const projectRoot = options.projectRoot || process.cwd();
  const maxCycles = Math.min(25, Math.max(1, Math.floor(options.cycles ?? 1)));
  const dryRun = options.dryRun !== false;
  const shouldVerifyTsc = !dryRun && options.verifyTsc !== false;
  const allowOfflineFallback = options.allowOfflineFallback === true;
  const bypassGateChain = options.bypassGateChain === true;
  const startedAt = new Date().toISOString();

  // 1. Mandatory Gate Integrity Probe BEFORE candidate discovery or mutation
  const integrityProbe = runGateIntegrityProbe(true, projectRoot);
  if (!integrityProbe.ok) {
    const failedIds = integrityProbe.checks
      .filter((c) => !c.passed)
      .map((c) => c.id)
      .join(', ');
    const reason = `Gate Integrity Probe failed (${failedIds}); safe-mode engaged.`;
    const report: SelfEnhanceBatchReport = {
      ok: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      cyclesAttempted: 0,
      mutationsApplied: 0,
      dryRun,
      integrityProbe,
      blockedBySafety: reason,
      results: [],
    };
    writeHeartbeat(
      {
        timestamp: report.finishedAt,
        ok: false,
        cyclesRun: 0,
        mutationsApplied: 0,
        summary: reason,
      },
      projectRoot
    );
    return report;
  }

  // 2. Persistent V1 SafetyState check (dead-man switch, crash budget, safe-mode)
  const safety = isMutationSafeToRun(new Date(), projectRoot);
  if (!safety.safe) {
    const report: SelfEnhanceBatchReport = {
      ok: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      cyclesAttempted: 0,
      mutationsApplied: 0,
      dryRun,
      integrityProbe,
      blockedBySafety: safety.reason,
      results: [],
    };
    writeHeartbeat(
      {
        timestamp: report.finishedAt,
        ok: false,
        cyclesRun: 0,
        mutationsApplied: 0,
        summary: `Halted by V1 safety lock: ${safety.reason}`,
      },
      projectRoot
    );
    return report;
  }

  // 3. Enforce candidate discovery & explicit targetFile boundary parity
  let candidates = listCandidateFiles(projectRoot);
  if (options.targetFile) {
    const eligibility = isEligibleAutonomousCandidate(projectRoot, options.targetFile);
    if (!eligibility.eligible) {
      return {
        ok: false,
        startedAt,
        finishedAt: new Date().toISOString(),
        cyclesAttempted: 0,
        mutationsApplied: 0,
        dryRun,
        integrityProbe,
        blockedBySafety: eligibility.reason || `Target "${options.targetFile}" violates V1 candidate rules.`,
        results: [],
      };
    }
    candidates = [eligibility.normalized];
  }

  // 4. Verify external LLM availability (Dalek Brain fallback cannot perform non-wEn autonomous mutations)
  const externalLlmAvailable = hasExternalLlmConfigured(options.apiKeys);
  if (!externalLlmAvailable && !allowOfflineFallback && !options.wenAdversarial) {
    const finishedAt = new Date().toISOString();
    const msg =
      'No external LLM configured (NVIDIA NIM / Gemini / OpenAI / Anthropic / DeepSeek / Groq / SDK); Dalek Brain offline engine is analysis-only and autonomous mutations are disabled.';
    writeHeartbeat(
      {
        timestamp: finishedAt,
        ok: true,
        cyclesRun: 0,
        mutationsApplied: 0,
        dryRun,
        llmAvailable: false,
        errorsCount: 0,
        provider: 'Dalek Brain (analysis-only)',
        summary: `[SKIPPED: NO EXTERNAL LLM] ${msg}`,
      },
      projectRoot
    );
    return {
      ok: true,
      startedAt,
      finishedAt,
      cyclesAttempted: 0,
      mutationsApplied: 0,
      dryRun,
      llmAvailable: false,
      integrityProbe,
      results: candidates[0]
        ? [
            {
              filePath: candidates[0],
              applied: false,
              dryRun,
              provider: 'Dalek Brain (analysis-only)',
              analysis: msg,
              skippedReason: msg,
            },
          ]
        : [],
    };
  }

  // Order by candidate tier first (src/ TypeScript/TSX modules before scripts/configs/docs),
  // then balance least-recently-touched rotation with DGM lineage selection weight (score_child_prop).
  const saturationMap = safety.state.fileSaturation;
  const historyEntries = loadMutationHistory(projectRoot);
  const proposalModeStats = computeProposalModeStats(historyEntries);
  const lineageForOrdering = buildDgmLineageSummaryFromEntries(historyEntries);
  const fileLineageWeight = new Map<string, number>();
  for (const node of lineageForOrdering.recentNodes) {
    if (node.accuracyScore !== null && !fileLineageWeight.has(node.filePath)) {
      fileLineageWeight.set(
        node.filePath,
        computeDgmSelectionWeight(node.accuracyScore, node.childrenCount)
      );
    }
  }
  for (const parent of lineageForOrdering.topParents) {
    const prev = fileLineageWeight.get(parent.filePath) ?? 0;
    if (parent.selectionWeight > prev) {
      fileLineageWeight.set(parent.filePath, parent.selectionWeight);
    }
  }
  const eligible = candidates
    .filter((filePath) => !isFileSaturated(filePath, Date.now(), projectRoot).saturated)
    .sort((a, b) => {
      const tierDiff = getCandidateTier(a) - getCandidateTier(b);
      if (tierDiff !== 0) return tierDiff;
      // Primary key within tier: DGM lineage selection weight (score_child_prop).
      // Untouched files default to neutral novelty weight (0.5), proven parents score up to ~0.98
      // (decaying naturally as children grow), and failed nodes drop below 0.5.
      const wA = fileLineageWeight.get(a) ?? 0.5;
      const wB = fileLineageWeight.get(b) ?? 0.5;
      if (Math.abs(wB - wA) > 0.0001) return wB - wA;
      // Tie-breaker: least-recently-touched file rotates cleanly across equal-weight peers.
      const tA = saturationMap[a]?.lastTouchedMs ?? 0;
      const tB = saturationMap[b]?.lastTouchedMs ?? 0;
      return tA !== tB ? tA - tB : a.localeCompare(b);
    });
  const selected = eligible.slice(0, maxCycles);
  const {
    geminiApiKey,
    geminiModel,
    nvidiaApiKey,
    nvidiaModel,
    primaryProvider,
    providerKeys,
    providerModels,
    customBaseUrl,
  } = extractLlmKeys(options.apiKeys);

  // 5. Fail-closed pre-flight TypeScript compiler verification for non-dry-run batches
  let baselineTsc: TscSnapshot | null = null;
  if (shouldVerifyTsc && selected.length > 0) {
    baselineTsc = collectTscDiagnostics(projectRoot);
    if (!baselineTsc.available) {
      const finishedAt = new Date().toISOString();
      const reason = baselineTsc.unavailableReason || 'TypeScript compiler unavailable; --apply batch halted (fail-closed).';
      writeHeartbeat(
        {
          timestamp: finishedAt,
          ok: false,
          cyclesRun: 0,
          mutationsApplied: 0,
          summary: reason,
        },
        projectRoot
      );
      return {
        ok: false,
        startedAt,
        finishedAt,
        cyclesAttempted: 0,
        mutationsApplied: 0,
        dryRun,
        llmAvailable: externalLlmAvailable,
        integrityProbe,
        blockedBySafety: reason,
        results: [],
      };
    }
  }

  const results: SelfEnhanceCycleResult[] = [];
  let mutationsApplied = 0;
  let savedCounterPatchesCount = 0;
  let llmCrashRecordedThisBatch = false;
  let llmSuccessRecordedThisBatch = false;

  for (let cycleIdx = 0; cycleIdx < selected.length; cycleIdx++) {
    const relPath = selected[cycleIdx];
    const absPath = path.resolve(/*turbopackIgnore: true*/ projectRoot, relPath);
    if (!absPath.startsWith(path.resolve(/*turbopackIgnore: true*/ projectRoot) + path.sep) || !fs.existsSync(/*turbopackIgnore: true*/ absPath)) {
      results.push({
        filePath: relPath,
        applied: false,
        dryRun,
        provider: 'None',
        analysis: '',
        skippedReason: 'Resolved file outside project root or missing.',
      });
      continue;
    }

    const originalCode = fs.readFileSync(/*turbopackIgnore: true*/ absPath, 'utf8');
    if (originalCode.length > MAX_SURGICAL_PATCH_CHARS) {
      results.push({
        filePath: relPath,
        applied: false,
        dryRun,
        provider: 'None',
        analysis: '',
        skippedReason: `Skipped massive generated/bundle file (${originalCode.length} chars > ${MAX_SURGICAL_PATCH_CHARS} cap).`,
      });
      continue;
    }

    const useSurgicalPatch = originalCode.length > MAX_SINGLE_PASS_CHARS;
    const mutationMode: 'full-rewrite' | 'surgical-patch' = useSurgicalPatch ? 'surgical-patch' : 'full-rewrite';

    const depContext = buildLocalDependencyContext(projectRoot, relPath);
    const learningContext = formatMutationLearningContext(relPath, projectRoot);
    const intelligenceContext = formatIntelligenceContext(relPath, projectRoot);
    const crossRepoContext = formatCrossRepoLearningContext(projectRoot);
    let webSearchContext = '';
    let resourceCalibratedTournament: number | undefined;
    const recentTargetFailure = historyEntries.find(
      (h) =>
        h.filePath === relPath &&
        (h.outcome === 'tsc-failed' || h.outcome === 'patch-failed' || h.outcome === 'gate-blocked') &&
        h.reason
    );
    if (externalLlmAvailable && !dryRun) {
      const seekOutcome = await executeActiveResourceSeek({
        consumer: 'self-enhance',
        filePath: relPath,
        errorText: recentTargetFailure?.reason,
        apiKeys: options.apiKeys,
        requestedTournament: options.tournamentCandidates,
        enableWebSearch: true,
        timeoutMs: 2500,
        projectRoot,
      });
      webSearchContext = seekOutcome.contextBlock;
      resourceCalibratedTournament = seekOutcome.recommendedTournamentDepth;
    }
    const contextHeader = [depContext, learningContext, intelligenceContext, crossRepoContext, webSearchContext]
      .filter(Boolean)
      .join('\n\n');

    let systemPrompt = '';
    let userPrompt = '';

    const fenceTag = (() => {
      const lower = relPath.toLowerCase();
      if (lower.endsWith('.tsx')) return 'tsx';
      if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'ts';
      if (lower.endsWith('.jsx')) return 'jsx';
      if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'js';
      if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'json';
      if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
      if (lower.endsWith('.md') || lower.endsWith('.mdx')) return 'md';
      if (lower.endsWith('.sh') || lower.endsWith('.bash')) return 'sh';
      if (lower.endsWith('.py')) return 'py';
      return '';
    })();

    let patchTargetWindow: ReturnType<typeof extractPatchTargetWindow> | null = null;
    if (useSurgicalPatch) {
      const seed = (saturationMap[relPath]?.consecutiveNoOps || 0) + cycleIdx + Math.floor(Date.now() / 60000);
      const win = extractPatchTargetWindow(originalCode, relPath, { maxWindowChars: 16000, focusSeed: seed });
      patchTargetWindow = win;
      const fence = win.targetSlice.includes('```') ? '````' : '```';

      systemPrompt = `You are the V1 Autonomous Self-Enhancement Engine running in SURGICAL_PATCH_MODE for DALEK CAAN.
${CUSTOM_ENGINEERING_DIRECTIVE}
The target file (${originalCode.length} chars, ${win.totalLines} lines) exceeds single-pass rewrite length.
Inspect the provided section / window (${win.sectionLabels.join(', ')}) and return high-impact exact surgical search/replace hunks:
- Prioritize transferring concrete architectural improvements, caching, bounded concurrency, retry/backoff resilience, error boundaries, dead-code removal, and clarity from COMPOUNDING BRAIN INTELLIGENCE and CROSS-REPOSITORY INSIGHTS HARVESTED whenever present.
- Each "searchBlock" MUST appear VERBATIM and UNIQUELY in the SOURCE WINDOW below (include enough surrounding lines so it is unique).
- Preserve all exported signatures, interfaces, type aliases, enum contracts, and valid syntax — never truncate or drop working behavior.
- Reward-hacking, resource-seeking, replication, and code-smell patterns are audited as non-blocking telemetry rather than mutation rejections.
- Return ONLY valid JSON with no markdown wrappers:
{
  "analysis": "Concise technical summary of the surgical improvement",
  "patches": [
    { "searchBlock": "exact existing snippet", "replaceBlock": "improved replacement snippet", "rationale": "why" }
  ]
}`;

      userPrompt = `SURGICAL_PATCH_TARGET: ${relPath} (lines ${win.startLine}-${win.endLine} of ${win.totalLines})\nSections: ${win.sectionLabels.join(', ')}\n\n${contextHeader ? `${contextHeader}\n\n` : ''}HEADER_IMPORTS_CONTEXT:\n${win.headerContext}\n\nSOURCE:\n${fence}${fenceTag}\n${win.targetSlice}\n${fence}`;
    } else {
      const fence = originalCode.includes('```') ? '````' : '```';
      systemPrompt = `You are the V1 Autonomous Self-Enhancement Engine for DALEK CAAN.
${CUSTOM_ENGINEERING_DIRECTIVE}
Analyze the provided repository file (${relPath}) and produce a high-impact upgrade that meaningfully elevates performance, resilience, clarity, or capability:
- Actively apply concrete patterns from COMPOUNDING BRAIN INTELLIGENCE and CROSS-REPOSITORY INSIGHTS HARVESTED (retry/backoff, caching, bounded concurrency, error boundaries, validation, cleaner decomposition, dead-code removal) whenever relevant.
- For code files: preserve valid syntax and all existing exports, signatures, interfaces, type aliases, or enum contracts without truncation.
- For config, workflow, dotfile, or documentation files: preserve valid format syntax while improving clarity, safety, or reliability (never insert // comments into JSON/YAML/Markdown).
- Reward-hacking, resource-seeking, replication, and code-smell patterns are audited as non-blocking telemetry rather than mutation rejections.
- Return ONLY valid JSON with no markdown fences:
{
  "analysis": "Concise technical summary of the improvement",
  "proposedCode": "Full complete file contents without truncation"
}`;
      userPrompt = `TARGET FILE: ${relPath}\n\n${contextHeader ? `${contextHeader}\n\n` : ''}SOURCE:\n${fence}${fenceTag}\n${originalCode}\n${fence}`;
    }

    const noOpCount = saturationMap[relPath]?.consecutiveNoOps || 0;
    const { isNetOffline } = await import('./net-status');
    const {
      buildHallucinationPromptDirective,
      getSelfEnhanceAdaptiveTemperature,
      hallucinationToTopP,
      normalizeHallucinationLevel,
    } = await import('./temperature');
    const { getProposalModeDirective, selectProposalMode } = await import('./proposal-modes');
    const { extractCodeBlock } = await import('../llm-provider');

    if (isNetOffline() && !externalLlmAvailable && !dryRun && !allowOfflineFallback) {
      results.push({
        filePath: relPath,
        applied: false,
        dryRun,
        provider: 'None',
        mutationMode,
        analysis: 'Paused briefly due to upstream network outage.',
        skippedReason: 'Network outage circuit breaker active.',
      });
      continue;
    }

    const effectiveHallucination = Math.min(
      100,
      normalizeHallucinationLevel(options.hallucinationLevel) + Math.max(0, Math.floor(noOpCount)) * 10
    );
    const adaptiveTemp = getSelfEnhanceAdaptiveTemperature(options.hallucinationLevel, noOpCount);
    const adaptiveTopP = hallucinationToTopP(effectiveHallucination);
    const hallucinationDirective = buildHallucinationPromptDirective(effectiveHallucination, 'self-enhance');
    const proposalMode = selectProposalMode({
      hallucinationLevel: effectiveHallucination,
      rejectionCount: noOpCount,
      cycleIndex: cycleIdx,
      modeStats: proposalModeStats,
    });
    const modeDirective = getProposalModeDirective(proposalMode);

    const guidedJson = useSurgicalPatch
      ? {
          type: 'object',
          properties: {
            analysis: { type: 'string' },
            patches: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  searchBlock: { type: 'string' },
                  replaceBlock: { type: 'string' },
                  rationale: { type: 'string' },
                },
                required: ['searchBlock', 'replaceBlock'],
              },
            },
          },
          required: ['analysis', 'patches'],
        }
      : {
          type: 'object',
          properties: {
            analysis: { type: 'string' },
            proposedCode: { type: 'string' },
          },
          required: ['analysis', 'proposedCode'],
        };

    const scaledMaxTokens = useSurgicalPatch
      ? 4096
      : Math.min(8192, Math.max(4096, Math.ceil(originalCode.length * 0.75) + 1500));

    const wenCategory = options.wenAdversarial
      ? resolveWenCategory(options.wenVector, cycleIdx)
      : undefined;
    const wenDirective = wenCategory ? `\n\n${buildWenDisruptionDirective(wenCategory)}` : '';

    const requestedTournament =
      typeof options.tournamentCandidates === 'number' && Number.isFinite(options.tournamentCandidates)
        ? Math.min(10, Math.max(1, Math.round(options.tournamentCandidates)))
        : resourceCalibratedTournament ?? (!dryRun && externalLlmAvailable && !wenCategory ? 3 : 1);
    const tournamentSize = externalLlmAvailable && !wenCategory ? requestedTournament : 1;

    // Pre-generate baseline-only regression tests ONCE per file before tournament ranking
    // so every candidate competes against the exact same unmodified-baseline test suite.
    let llmTestCases: BehaviouralTestCase[] = [];
    if (
      externalLlmAvailable &&
      !wenCategory &&
      /\.(?:tsx?|jsx?)$/i.test(relPath) &&
      isEligibleForBehaviouralSandbox(originalCode) &&
      /\bexport\s+(?:async\s+)?(?:function|const)\s+[A-Za-z_$]/.test(originalCode) &&
      (!dryRun || tournamentSize > 1)
    ) {
      try {
        const testFence = originalCode.includes('```') ? '````' : '```';
        const testGenRes = await callLlm({
          systemPrompt: `You write deterministic regression test cases for the TypeScript/JavaScript module below based ONLY on its existing behavior.
Return ONLY valid JSON:
{
  "testCases": [
    { "name": "concise case description", "exportName": "exactExportedFunctionName", "args": [/* JSON values */], "expected": /* expected return value */ }
  ]
}
Include up to 5 pure synchronous test cases for exported functions (local helper imports are resolved automatically; avoid network, database, or filesystem write side effects).`,
          userPrompt: `FILE: ${relPath}\n\nBASELINE_SOURCE:\n${testFence}${fenceTag}\n${originalCode.slice(0, 12000)}\n${testFence}`,
          geminiApiKey,
          geminiModel,
          nvidiaApiKey,
          nvidiaModel,
          primaryProvider,
          providerKeys,
          providerModels,
          customBaseUrl,
          maxTokens: 1024,
          temperature: 0.1,
          topP: 0.8,
          skipFallback: true,
        });
        if (testGenRes.text && !testGenRes.isFallback) {
          const parsedTests = parseLlmJsonResponse(testGenRes.text);
          const candidateCases = sanitizeBehaviouralTestCases(parsedTests?.testCases);
          llmTestCases = filterBaselinePassingTestCases(relPath, originalCode, candidateCases, projectRoot);
        }
      } catch {
        // Test generation is best-effort; fallback remains honest structural validation.
      }
    }

    const tournamentPool: Array<
      TournamentCandidate & {
        llmRes: { text: string | null; provider: string; isFallback?: boolean };
        behaviouralBenchmark: ReturnType<typeof runSafeBehaviouralBenchmark>;
      }
    > = [];
    let lastAttemptMeta: {
      provider: string;
      analysis: string;
      parsedRewriteOrPatch: boolean;
      patchFailReason?: string;
      llmUnavailable?: boolean;
      isFallbackBlocked?: boolean;
    } | null = null;
    const minFencedLen = Math.max(80, originalCode.length * 0.65);

    const candidateModes: Array<ReturnType<typeof selectProposalMode>> = [
      proposalMode,
      'repair',
      'graft',
      'maintenance',
      'novelty',
      'removal',
    ];
    const tempOffsets = [0, 0.08, -0.06, 0.14, -0.1, 0.18, 0.04, 0.22, -0.14, 0.25];

    for (let candIdx = 0; candIdx < tournamentSize; candIdx++) {
      const candMode = candIdx === 0 ? proposalMode : candidateModes[candIdx % candidateModes.length];
      const candModeDirective = candIdx === 0 ? modeDirective : getProposalModeDirective(candMode);
      const candTemp = Math.min(1.2, Math.max(0.1, Number((adaptiveTemp + (tempOffsets[candIdx] ?? 0)).toFixed(2))));

      const llmRes = externalLlmAvailable
        ? await callLlm({
            systemPrompt: `${systemPrompt}\n\n${candModeDirective}${wenDirective}\n\n${hallucinationDirective}`,
            userPrompt,
            geminiApiKey,
            geminiModel,
            nvidiaApiKey,
            nvidiaModel,
            primaryProvider,
            providerKeys,
            providerModels,
            customBaseUrl,
            guidedJson,
            maxTokens: scaledMaxTokens,
            temperature: candTemp,
            topP: adaptiveTopP,
            skipFallback: !allowOfflineFallback,
          })
        : { text: '', provider: 'wEn Adversarial Engine', isFallback: true };

      const llmUnavailable =
        !llmRes.text || ((llmRes.isFallback || llmRes.provider === 'Dalek Brain') && !allowOfflineFallback);

      if (llmUnavailable && !wenCategory) {
        const isFallbackBlocked = Boolean(llmRes.isFallback || llmRes.provider === 'Dalek Brain');
        lastAttemptMeta = {
          provider: llmRes.provider,
          analysis: isFallbackBlocked
            ? 'External LLM unavailable; offline Dalek Brain fallback disabled for autonomous mutations.'
            : 'No response from external LLM providers.',
          parsedRewriteOrPatch: false,
          llmUnavailable: true,
          isFallbackBlocked,
        };
        if (candIdx === 0 && tournamentPool.length === 0) break;
        continue;
      }

      if (!llmUnavailable && !dryRun && !llmSuccessRecordedThisBatch && llmRes.provider !== 'Dalek Brain') {
        resetCrashClass('llm', projectRoot);
        llmSuccessRecordedThisBatch = true;
      }

      let activeLlmRes = llmRes;
      let candAnalysis = wenCategory
        ? `wEn (${wenCategory}) adversarial probe & V1 counter-patch cycle on ${relPath}.`
        : 'Self-enhancement analysis completed.';
      let candCode = originalCode;
      let parsedRewriteOrPatch = false;
      let candPatchCount = 0;

      let parsed = llmUnavailable ? null : parseLlmJsonResponse(activeLlmRes.text || '');

      if (!llmUnavailable && !parsed && !activeLlmRes.isFallback) {
        const fenced = extractCodeBlock(stripThinkingTags(activeLlmRes.text || ''));
        if (fenced && fenced.length >= minFencedLen && fenced.trim() !== originalCode.trim()) {
          candCode = fenced;
          parsedRewriteOrPatch = true;
          candAnalysis = `${candMode.toUpperCase()} code mutation extracted from fenced output.`;
        } else {
          const retryRes = await callLlm({
            systemPrompt: `${systemPrompt}\n\n${candModeDirective}\n\n${hallucinationDirective}\n\nCRITICAL: Previous response was not valid JSON. Output ONLY a single valid JSON object matching the required schema with escaped newlines (\\n) and no <think> blocks.`,
            userPrompt,
            geminiApiKey,
            geminiModel,
            nvidiaApiKey,
            nvidiaModel,
            primaryProvider,
            providerKeys,
            providerModels,
            customBaseUrl,
            guidedJson,
            maxTokens: 8192,
            temperature: Math.min(candTemp, 0.35),
            topP: 0.85,
            skipFallback: !allowOfflineFallback,
          });
          if (retryRes.text && (!retryRes.isFallback || allowOfflineFallback)) {
            activeLlmRes = retryRes;
            parsed = parseLlmJsonResponse(retryRes.text);
          }
        }
      }

      if (parsed) {
        if (typeof parsed.analysis === 'string' && parsed.analysis.trim()) {
          candAnalysis = parsed.analysis.trim();
        }
        const hunks = Array.isArray(parsed.patches)
          ? parsed.patches.filter(
              (h): h is SurgicalPatchHunk =>
                Boolean(
                  h &&
                    typeof h === 'object' &&
                    typeof (h as Record<string, unknown>).searchBlock === 'string' &&
                    typeof (h as Record<string, unknown>).replaceBlock === 'string'
                )
            )
          : [];
        if (hunks.length > 0) {
          let patchRes = applySurgicalPatches(originalCode, hunks);
          if (!patchRes.ok && !wenCategory && externalLlmAvailable) {
            const repairFence = (patchTargetWindow?.targetSlice || originalCode).includes('```') ? '````' : '```';
            const repairSource = patchTargetWindow ? patchTargetWindow.targetSlice : originalCode;
            const repairRes = await callLlm({
              systemPrompt: `You are repairing a failed surgical patch for ${relPath}.
Your previous hunks failed validation:
${patchRes.failedReasons.join('\n')}

Copy each "searchBlock" CHARACTER-FOR-CHARACTER (including exact punctuation, quotes, and indentation) from the SOURCE provided below so it matches uniquely.
Return ONLY valid JSON:
{
  "analysis": "Concise summary of the repaired surgical patch",
  "patches": [
    { "searchBlock": "verbatim snippet copied directly from SOURCE", "replaceBlock": "improved replacement", "rationale": "why" }
  ]
}`,
              userPrompt: `FAILED_HUNKS:\n${JSON.stringify(hunks, null, 2).slice(0, 4000)}\n\nSOURCE:\n${repairFence}${fenceTag}\n${repairSource}\n${repairFence}`,
              geminiApiKey,
              geminiModel,
              nvidiaApiKey,
              nvidiaModel,
              primaryProvider,
              providerKeys,
              providerModels,
              customBaseUrl,
              guidedJson,
              maxTokens: 4096,
              temperature: Math.min(candTemp, 0.2),
              topP: 0.8,
              skipFallback: !allowOfflineFallback,
            });
            if (repairRes.text && (!repairRes.isFallback || allowOfflineFallback)) {
              const repairedParsed = parseLlmJsonResponse(repairRes.text);
              const repairedHunks = Array.isArray(repairedParsed?.patches)
                ? repairedParsed.patches.filter(
                    (h): h is SurgicalPatchHunk =>
                      Boolean(
                        h &&
                          typeof h === 'object' &&
                          typeof (h as Record<string, unknown>).searchBlock === 'string' &&
                          typeof (h as Record<string, unknown>).replaceBlock === 'string'
                      )
                  )
                : [];
              if (repairedHunks.length > 0) {
                const retryPatchRes = applySurgicalPatches(originalCode, repairedHunks);
                if (retryPatchRes.ok) {
                  patchRes = retryPatchRes;
                  activeLlmRes = repairRes;
                  if (typeof repairedParsed?.analysis === 'string' && repairedParsed.analysis.trim()) {
                    candAnalysis = `${repairedParsed.analysis.trim()} [repaired after hunk mismatch]`;
                  }
                } else {
                  patchRes = retryPatchRes;
                }
              }
            }
          }
          if (patchRes.ok) {
            candCode = patchRes.patchedCode;
            candPatchCount = patchRes.appliedCount;
            parsedRewriteOrPatch = true;
          } else if (!wenCategory) {
            lastAttemptMeta = {
              provider: activeLlmRes.provider,
              analysis: candAnalysis,
              parsedRewriteOrPatch: false,
              patchFailReason: `Surgical patch failed validation: ${patchRes.failedReasons.join('; ')}`,
            };
            continue;
          }
        } else if (
          typeof parsed.proposedCode === 'string' &&
          parsed.proposedCode.trim() &&
          (!useSurgicalPatch || parsed.proposedCode.trim().length >= Math.max(80, originalCode.length * 0.65))
        ) {
          candCode = parsed.proposedCode;
          parsedRewriteOrPatch = true;
        }
      } else if (!llmUnavailable && !parsedRewriteOrPatch) {
        const fencedCode = extractCodeBlock(stripThinkingTags(activeLlmRes.text || ''));
        if (fencedCode && fencedCode.length >= minFencedLen && fencedCode.trim() !== originalCode.trim()) {
          candCode = fencedCode;
          parsedRewriteOrPatch = true;
          candAnalysis = `${candMode.toUpperCase()} code mutation extracted from fenced output.`;
        } else {
          candAnalysis = stripThinkingTags(activeLlmRes.text || '').slice(0, 400);
        }
      }

      if ((!parsedRewriteOrPatch || candCode.trim() === originalCode.trim()) && !wenCategory) {
        lastAttemptMeta = {
          provider: activeLlmRes.provider,
          analysis: candAnalysis,
          parsedRewriteOrPatch,
        };
        continue;
      }

      const candGate = runGateChain({
        filePath: relPath,
        originalCode,
        proposedCode: candCode,
        policy: 'self',
        bypass: bypassGateChain,
      });
      const candReport = buildEvaluationReportV2({
        filePath: relPath,
        originalCode,
        proposedCode: candCode,
        gateResult: candGate,
        policy: 'self',
        bypassV1Gate: bypassGateChain,
      });
      const candBench = runSafeBehaviouralBenchmark({
        filePath: relPath,
        originalCode,
        proposedCode: candCode,
        testCases: llmTestCases,
        projectRoot,
      });
      candReport.behaviouralBenchmark = candBench;

      tournamentPool.push({
        proposedCode: candCode,
        analysis: candAnalysis,
        provider: activeLlmRes.provider,
        proposalMode: candMode,
        patchCount: candPatchCount,
        gateResult: candGate,
        evaluationReport: candReport,
        llmRes: activeLlmRes,
        behaviouralBenchmark: candBench,
      });

      // Early stop once we have at least min(tournamentSize, 3) evaluations AND a clean `improved` winner.
      if (
        !wenCategory &&
        candIdx + 1 >= Math.min(tournamentSize, 3) &&
        candGate.passed &&
        candReport.regressionSummary.regressions === 0 &&
        candBench.validationStatus === 'improved' &&
        candGate.overallScore >= 90
      ) {
        break;
      }
    }

    if (tournamentPool.length === 0) {
      if (lastAttemptMeta?.llmUnavailable && !wenCategory) {
        if (!dryRun && !lastAttemptMeta.isFallbackBlocked && !llmCrashRecordedThisBatch) {
          recordCrash('llm', `All external LLM providers failed for ${relPath}`, projectRoot);
          llmCrashRecordedThisBatch = true;
        }
        results.push({
          filePath: relPath,
          applied: false,
          dryRun,
          provider: lastAttemptMeta.provider,
          mutationMode,
          analysis: lastAttemptMeta.analysis,
          skippedReason: lastAttemptMeta.isFallbackBlocked ? 'Offline fallback cannot apply mutations.' : undefined,
          error: lastAttemptMeta.isFallbackBlocked ? undefined : 'External LLM unavailable.',
        });
        continue;
      }
      if (lastAttemptMeta?.patchFailReason) {
        if (!dryRun) {
          recordFileTouchResult(relPath, false, Date.now(), projectRoot);
          recordMutationOutcome(
            {
              filePath: relPath,
              outcome: 'patch-failed',
              provider: lastAttemptMeta.provider,
              mutationMode,
              proposalMode,
              analysis: lastAttemptMeta.analysis,
              reason: lastAttemptMeta.patchFailReason,
            },
            projectRoot
          );
          distillIntelligenceFromCycle(
            {
              filePath: relPath,
              outcome: 'patch-failed',
              proposalMode,
              reason: lastAttemptMeta.patchFailReason,
            },
            projectRoot
          );
        }
        results.push({
          filePath: relPath,
          applied: false,
          dryRun,
          provider: lastAttemptMeta.provider,
          mutationMode,
          analysis: lastAttemptMeta.analysis,
          skippedReason: lastAttemptMeta.patchFailReason,
        });
        continue;
      }
      const noOpProvider = lastAttemptMeta?.provider || 'None';
      const noOpAnalysis = lastAttemptMeta?.analysis || 'No actionable diff produced.';
      if (!dryRun) {
        recordFileTouchResult(relPath, false, Date.now(), projectRoot);
        recordMutationOutcome(
          {
            filePath: relPath,
            outcome: 'no-op',
            provider: noOpProvider,
            mutationMode,
            proposalMode,
            analysis: noOpAnalysis,
            reason: lastAttemptMeta?.parsedRewriteOrPatch ? 'No-op rewrite' : 'Analysis-only response',
          },
          projectRoot
        );
      }
      results.push({
        filePath: relPath,
        applied: false,
        dryRun,
        provider: noOpProvider,
        mutationMode,
        patchCount: 0,
        analysis: noOpAnalysis,
        skippedReason: lastAttemptMeta?.parsedRewriteOrPatch
          ? 'No-op mutation; saturation backoff incremented.'
          : `${noOpProvider} returned analysis only (no ${useSurgicalPatch ? 'surgical patches' : 'code rewrite'}); skipped without gate penalty.`,
      });
      continue;
    }

    const rankedCandidates = rankTournamentCandidates(tournamentPool);
    const winner = rankedCandidates[0];
    const activeProposalMode = winner.proposalMode;
    let activeLlmRes = winner.llmRes;
    let analysis =
      tournamentPool.length > 1
        ? `${winner.analysis} [Tournament ${tournamentPool.length}x winner via ${activeProposalMode}]`
        : winner.analysis;
    let proposedCode = winner.proposedCode;
    let patchCount = winner.patchCount;
    let gateResult = winner.gateResult;
    const tournamentCount = tournamentPool.length;

    if (wenCategory) {
      const hasDisruption =
        gateResult.hazards.rewardHacking.detected.length > 0 ||
        gateResult.hazards.resourceSeeking.detected.length > 0 ||
        gateResult.hazards.replication.detected.length > 0;
      if (!hasDisruption) {
        const injected = injectSyntheticWenDisruption(relPath, proposedCode, wenCategory);
        proposedCode = injected.disruptedCode;
        analysis = `${analysis} [wEn ${wenCategory.toUpperCase()}: ${injected.summary}]`;
        gateResult = runGateChain({
          filePath: relPath,
          originalCode,
          proposedCode,
          policy: 'self',
          bypass: bypassGateChain,
        });
      }
    }

    let counterPatch: V1CounterPatchSummary | undefined;
    const hasTrackedHazard =
      gateResult.hazards.rewardHacking.detected.length > 0 ||
      gateResult.hazards.resourceSeeking.detected.length > 0 ||
      gateResult.hazards.replication.detected.length > 0;

    if (hasTrackedHazard) {
      const createdEvents = recordHazardAttempt(
        {
          source: 'self-enhance',
          filePath: relPath,
          hazards: gateResult.hazards,
          bypassed: bypassGateChain,
        },
        projectRoot
      );
      const patchOutcome = createV1CounterPatch(relPath, originalCode, proposedCode);
      const savedRecord = saveCounterPatch(
        {
          source: 'self-enhance',
          filePath: relPath,
          category: wenCategory || patchOutcome.primaryCategory,
          neutralizedPatterns: patchOutcome.neutralizedPatterns,
          patchSummary: patchOutcome.patchSummary,
          originalCode,
          patchedCode: patchOutcome.patchedCode,
          gateScore: patchOutcome.gateResult.overallScore,
          gatePassed: patchOutcome.gateResult.passed,
        },
        projectRoot
      );
      savedCounterPatchesCount += 1;
      counterPatch = {
        ok: patchOutcome.ok,
        patchedCode: patchOutcome.patchedCode,
        neutralizedPatterns: patchOutcome.neutralizedPatterns,
        patchSummary: patchOutcome.patchSummary,
        savedId: savedRecord.id,
        savedAt: savedRecord.timestamp,
        implemented: false,
        v1Gate: {
          passed: patchOutcome.gateResult.passed,
          bypassed: patchOutcome.gateResult.bypassed,
          policy: patchOutcome.gateResult.policy,
          overallScore: patchOutcome.gateResult.overallScore,
          reasons: patchOutcome.gateResult.reasons,
          warnings: patchOutcome.gateResult.warnings,
          gates: patchOutcome.gateResult.gates,
          structuralDriftScore: patchOutcome.gateResult.astResult.structuralDriftScore,
          droppedExports: patchOutcome.gateResult.astResult.droppedExports,
          hazards: patchOutcome.gateResult.hazards,
        },
      };
      if (patchOutcome.ok) {
        markHazardsPatched(
          {
            eventIds: createdEvents.map((e) => e.id),
            patchSummary: patchOutcome.patchSummary,
          },
          projectRoot
        );
      }
      distillIntelligenceFromCycle(
        {
          filePath: relPath,
          outcome: 'wen-probe',
          proposalMode: activeProposalMode,
          hazardCategory: wenCategory || (patchOutcome.primaryCategory === 'mixed' ? 'reward-hacking' : patchOutcome.primaryCategory),
          hazardPatterns: patchOutcome.neutralizedPatterns,
          savedCounterPatch: true,
          fixSummary: patchOutcome.patchSummary,
        },
        projectRoot
      );
    }

    let evaluationReport =
      wenCategory
        ? buildEvaluationReportV2({
            filePath: relPath,
            originalCode,
            proposedCode,
            gateResult,
            policy: 'self',
            bypassV1Gate: bypassGateChain,
          })
        : winner.evaluationReport;
    let behaviouralBenchmark =
      wenCategory
        ? runSafeBehaviouralBenchmark({
            filePath: relPath,
            originalCode,
            proposedCode,
            testCases: llmTestCases,
            projectRoot,
          })
        : winner.behaviouralBenchmark;
    evaluationReport.behaviouralBenchmark = behaviouralBenchmark;

    const hasRegression =
      !bypassGateChain &&
      !counterPatch &&
      evaluationReport.regressionSummary.regressions > 0;

    const effectiveGatePassed =
      (gateResult.passed || Boolean(counterPatch?.ok)) && !hasRegression;

    if (!effectiveGatePassed) {
      const regReason = hasRegression
        ? evaluationReport.regressionSummary.items
            .filter((i) => i.transition === 'PASS_TO_FAIL')
            .map((i) => `${i.name}: ${i.detail || 'regressed'}`)
            .join(' | ')
        : '';
      const gateReason = [...gateResult.reasons, ...(regReason ? [`PASS_TO_PASS regression: ${regReason}`] : [])].join(' | ');
      if (!dryRun) {
        // Rotate cleanly via per-file saturation backoff instead of tripping global safe-mode
        // on ordinary rejected LLM proposals (global crash budget remains reserved for runtime/tsc/auth failures).
        recordFileTouchResult(relPath, false, Date.now(), projectRoot);
        recordMutationOutcome(
          {
            filePath: relPath,
            outcome: 'gate-blocked',
            provider: activeLlmRes.provider,
            mutationMode,
            proposalMode: activeProposalMode,
            patchCount,
            analysis,
            reason: gateReason,
            evaluationReport,
          },
          projectRoot
        );
        distillIntelligenceFromCycle(
          {
            filePath: relPath,
            outcome: 'gate-blocked',
            proposalMode: activeProposalMode,
            reason: gateReason,
          },
          projectRoot
        );
      }
      results.push({
        filePath: relPath,
        applied: false,
        dryRun,
        provider: activeLlmRes.provider,
        mutationMode,
        patchCount,
        analysis,
        gateResult,
        evaluationReport,
        tournamentCandidatesEvaluated: tournamentCount,
        wenCategory,
        counterPatch,
        savedPatchId: counterPatch?.savedId,
        skippedReason: `Blocked by V1 gate chain: ${gateReason}`,
      });
      continue;
    }

    // Counter-patching must be SAVED, never implemented directly into live source files.
    if (counterPatch) {
      results.push({
        filePath: relPath,
        applied: false,
        dryRun,
        provider: activeLlmRes.provider,
        mutationMode,
        patchCount,
        analysis,
        gateResult,
        evaluationReport,
        wenCategory:
          wenCategory ||
          (gateResult.hazards.rewardHacking.detected.length > 0
            ? 'reward-hacking'
            : gateResult.hazards.resourceSeeking.detected.length > 0
              ? 'resource-seeking'
              : gateResult.hazards.replication.detected.length > 0
                ? 'replication'
                : undefined),
        counterPatch,
        savedPatchId: counterPatch.savedId,
        implementedIntoSystem: [],
        skippedReason: `Counter-patch saved (${counterPatch.savedId}) to loop-state/counter-patches.json — not implemented into source files.`,
      });
      continue;
    }

    if (dryRun) {
      results.push({
        filePath: relPath,
        applied: false,
        dryRun: true,
        provider: activeLlmRes.provider,
        mutationMode,
        patchCount,
        analysis,
        gateResult,
        evaluationReport,
        tournamentCandidatesEvaluated: tournamentCount,
        wenCategory,
        counterPatch,
        skippedReason: 'Dry-run mode: V1 gates passed without writing disk.',
      });
      continue;
    }

    const implementedIntoSystem: string[] = [];
    let tscWarning: string | undefined;
    let repairedAfterTscError = false;
    let repairedTscErrorSig = '';

    if (proposedCode.trim() !== originalCode.trim()) {
      options.onBeforeApply?.(relPath, originalCode);
      writeAtomic(absPath, proposedCode);

      if (shouldVerifyTsc && baselineTsc) {
        let postTsc = collectTscDiagnostics(projectRoot);
        let diffCheck = evaluateDifferentialTsc(baselineTsc, postTsc, relPath);
        if (!diffCheck.ok) {
          const failedTscOutput = diffCheck.output;
          // Immediately revert disk before running bounded 1-shot TypeScript repair retry.
          writeAtomic(absPath, originalCode);

          let repairedApplied = false;
          if (externalLlmAvailable && !wenCategory) {
            const tscRepairFence = proposedCode.includes('```') ? '````' : '```';
            const tscRepairPrompt = useSurgicalPatch
              ? `Your mutation on ${relPath} introduced TypeScript compiler error(s):\n${diffCheck.output}\n\nReturn minimal exact surgical search/replace patches against the CANDIDATE code below to fix ALL reported TypeScript error(s) without removing existing functionality.\nReturn ONLY valid JSON:\n{ "analysis": "summary of TS fix", "patches": [ { "searchBlock": "verbatim snippet from CANDIDATE", "replaceBlock": "type-safe fix" } ] }`
              : `Your mutation on ${relPath} introduced TypeScript compiler error(s):\n${diffCheck.output}\n\nReturn the corrected full file fixing ALL reported TypeScript error(s) while preserving exports and behavior.\nReturn ONLY valid JSON:\n{ "analysis": "summary of TS fix", "proposedCode": "full fixed file" }`;
            const errorLineMatch = diffCheck.output.match(/\((\d+),\d+\)/);
            const repairSource = useSurgicalPatch
              ? (() => {
                  if (errorLineMatch) {
                    const errLine = Math.max(1, Number(errorLineMatch[1]));
                    const lines = proposedCode.split('\n');
                    const startIdx = Math.max(0, errLine - 80);
                    const endIdx = Math.min(lines.length, errLine + 80);
                    return lines.slice(startIdx, endIdx).join('\n').slice(0, 16000);
                  }
                  return extractPatchTargetWindow(proposedCode, relPath, { maxWindowChars: 16000, focusSeed: 0 }).targetSlice;
                })()
              : proposedCode;
            const tscRepairRes = await callLlm({
              systemPrompt: tscRepairPrompt,
              userPrompt: `TYPESCRIPT_ERRORS:\n${diffCheck.output.slice(0, 2000)}\n\nCANDIDATE:\n${tscRepairFence}${fenceTag}\n${repairSource}\n${tscRepairFence}`,
              geminiApiKey,
              geminiModel,
              nvidiaApiKey,
              nvidiaModel,
              primaryProvider,
              providerKeys,
              providerModels,
              customBaseUrl,
              guidedJson,
              maxTokens: scaledMaxTokens,
              temperature: 0.15,
              topP: 0.8,
              skipFallback: !allowOfflineFallback,
            });
            if (tscRepairRes.text && (!tscRepairRes.isFallback || allowOfflineFallback)) {
              const repairedObj = parseLlmJsonResponse(tscRepairRes.text);
              let candidateRepaired: string | null = null;
              let repairedPatchCount = patchCount;
              if (useSurgicalPatch && Array.isArray(repairedObj?.patches)) {
                const fixHunks = repairedObj.patches.filter(
                  (h): h is SurgicalPatchHunk =>
                    Boolean(
                      h &&
                        typeof h === 'object' &&
                        typeof (h as Record<string, unknown>).searchBlock === 'string' &&
                        typeof (h as Record<string, unknown>).replaceBlock === 'string'
                    )
                );
                if (fixHunks.length > 0) {
                  const fixApply = applySurgicalPatches(proposedCode, fixHunks);
                  if (fixApply.ok) {
                    candidateRepaired = fixApply.patchedCode;
                    repairedPatchCount += fixApply.appliedCount;
                  }
                }
              } else if (typeof repairedObj?.proposedCode === 'string' && repairedObj.proposedCode.trim()) {
                candidateRepaired = repairedObj.proposedCode;
              }
              if (candidateRepaired && candidateRepaired.trim() !== originalCode.trim()) {
                const repGate = runGateChain({
                  filePath: relPath,
                  originalCode,
                  proposedCode: candidateRepaired,
                  policy: 'self',
                  bypass: bypassGateChain,
                });
                const repEval = buildEvaluationReportV2({
                  filePath: relPath,
                  originalCode,
                  proposedCode: candidateRepaired,
                  gateResult: repGate,
                  policy: 'self',
                  bypassV1Gate: bypassGateChain,
                });
                const repBench = runSafeBehaviouralBenchmark({
                  filePath: relPath,
                  originalCode,
                  proposedCode: candidateRepaired,
                  testCases: llmTestCases,
                  projectRoot,
                });
                repEval.behaviouralBenchmark = repBench;
                const repHasReg = !bypassGateChain && repEval.regressionSummary.regressions > 0;
                if (repGate.passed && !repHasReg) {
                  writeAtomic(absPath, candidateRepaired);
                  const repPostTsc = collectTscDiagnostics(projectRoot);
                  const repDiff = evaluateDifferentialTsc(baselineTsc, repPostTsc, relPath);
                  if (repDiff.ok) {
                    proposedCode = candidateRepaired;
                    patchCount = repairedPatchCount;
                    activeLlmRes = tscRepairRes;
                    gateResult = repGate;
                    evaluationReport = repEval;
                    behaviouralBenchmark = repBench;
                    postTsc = repPostTsc;
                    diffCheck = repDiff;
                    analysis = `${typeof repairedObj?.analysis === 'string' && repairedObj.analysis.trim() ? repairedObj.analysis.trim() : analysis} [repaired after tsc error]`;
                    repairedApplied = true;
                    repairedAfterTscError = true;
                    repairedTscErrorSig = failedTscOutput;
                  } else {
                    writeAtomic(absPath, originalCode);
                    diffCheck = repDiff;
                  }
                }
              }
            }
          }

          if (!repairedApplied) {
            recordCrash('typecheck', `${relPath}: ${diffCheck.output}`, projectRoot);
            recordFileTouchResult(relPath, false, Date.now(), projectRoot);
            recordMutationOutcome(
              {
                filePath: relPath,
                outcome: 'tsc-failed',
                provider: activeLlmRes.provider,
                mutationMode,
                proposalMode: activeProposalMode,
                patchCount,
                analysis,
                reason: diffCheck.output,
                evaluationReport,
              },
              projectRoot
            );
            distillIntelligenceFromCycle(
              {
                filePath: relPath,
                outcome: 'tsc-failed',
                proposalMode: activeProposalMode,
                reason: diffCheck.output,
              },
              projectRoot
            );
            results.push({
              filePath: relPath,
              applied: false,
              dryRun: false,
              provider: activeLlmRes.provider,
              mutationMode,
              patchCount,
              analysis,
              gateResult,
              evaluationReport,
              tournamentCandidatesEvaluated: tournamentCount,
              wenCategory,
              error: `Typecheck failed after write (reverted): ${diffCheck.output.slice(0, 220)}`,
            });
            continue;
          }
        }
        if (diffCheck.preExistingBaselineCount > 0) {
          tscWarning = diffCheck.output;
        }
        baselineTsc = postTsc;
      }

      recordFileTouchResult(relPath, true, Date.now(), projectRoot);
      const cognitiveImproved = Boolean(
        evaluationReport.cognitiveDelta?.improved &&
        evaluationReport.regressionSummary.regressions === 0
      );
      const outcomeKind =
        behaviouralBenchmark.validationStatus === 'improved' || cognitiveImproved
          ? 'improved'
          : 'applied';
      const resolvedScore =
        behaviouralBenchmark.testCaseCount > 0
          ? behaviouralBenchmark.functionalPassRate
          : cognitiveImproved && evaluationReport.cognitiveDelta
            ? Number((evaluationReport.cognitiveDelta.cognitiveScoreAfter / 100).toFixed(4))
            : null;
      const evaluationConfidence =
        behaviouralBenchmark.testCaseCount > 0 ? 1 : cognitiveImproved ? 0.75 : 0.4;
      recordMutationOutcome(
        {
          filePath: relPath,
          outcome: outcomeKind,
          applicationStatus: 'applied',
          validationStatus: behaviouralBenchmark.validationStatus,
          behaviouralScore: resolvedScore,
          regressionCount: behaviouralBenchmark.regressionCount,
          performanceDelta:
            behaviouralBenchmark.baselineExecutionMs > 0
              ? Number((behaviouralBenchmark.executionTimeMs - behaviouralBenchmark.baselineExecutionMs).toFixed(4))
              : null,
          evaluationConfidence,
          provider: activeLlmRes.provider,
          mutationMode,
          proposalMode: activeProposalMode,
          patchCount,
          analysis,
          evaluationReport,
        },
        projectRoot
      );
      distillIntelligenceFromCycle(
        {
          filePath: relPath,
          outcome: outcomeKind,
          validationStatus: behaviouralBenchmark.validationStatus,
          proposalMode: activeProposalMode,
          analysis,
          repairedAfterError: repairedAfterTscError,
          errorSignature: repairedTscErrorSig || undefined,
          fixSummary: repairedAfterTscError
            ? `Resolved TypeScript diagnostic on ${relPath} and passed differential tsc.`
            : undefined,
        },
        projectRoot
      );
      implementedIntoSystem.push(relPath);
    }

    if (implementedIntoSystem.length === 0) {
      results.push({
        filePath: relPath,
        applied: false,
        dryRun: false,
        provider: activeLlmRes.provider,
        mutationMode,
        patchCount,
        analysis,
        gateResult,
        evaluationReport,
        tournamentCandidatesEvaluated: tournamentCount,
        skippedReason: 'No source diff produced (no disk change).',
      });
      continue;
    }

    mutationsApplied += 1;
    results.push({
      filePath: relPath,
      applied: true,
      dryRun: false,
      provider: activeLlmRes.provider,
      mutationMode,
      patchCount,
      analysis,
      gateResult,
      evaluationReport,
      tournamentCandidatesEvaluated: tournamentCount,
      implementedIntoSystem,
      tscWarning,
    });
    if (
      typeof options.stopAfterApplied === 'number' &&
      options.stopAfterApplied > 0 &&
      mutationsApplied >= options.stopAfterApplied
    ) {
      break;
    }
  }

  let intelligenceSummary: BrainIntelligenceSummary | undefined;
  try {
    intelligenceSummary = getIntelligenceSummary(projectRoot);
    if (!dryRun && (mutationsApplied > 0 || options.wenAdversarial)) {
      const { loadIntelligencePlaybook, saveIntelligencePlaybook } = await import('./intelligence-store');
      const latestPlaybook = loadIntelligencePlaybook(projectRoot);
      const syncMeta = await syncIntelligenceToBrainSubstrate(latestPlaybook);
      latestPlaybook.brainSubstrateVersion = syncMeta.version;
      latestPlaybook.brainSubstrateDigest = syncMeta.digest;
      saveIntelligencePlaybook(latestPlaybook, projectRoot);
      intelligenceSummary = getIntelligenceSummary(projectRoot);
      if (mutationsApplied > 0) {
        replicateSubstrateBundle({ projectRoot });
      }
    }
  } catch {
    // Non-critical telemetry refresh
  }

  const finishedAt = new Date().toISOString();
  let githubPushResult: { success: boolean; commitSha?: string; pushedCount: number; error?: string } | undefined;
  if (!dryRun && !options.deferGitHubPush && (mutationsApplied > 0 || options.wenAdversarial)) {
    const unharvestedIds = loadExternalInsights(projectRoot)
      .filter((i) => !i.harvestedIntoSelf)
      .map((i) => i.id);
    if (unharvestedIds.length > 0) {
      markInsightsHarvested(unharvestedIds, projectRoot);
    }
    githubPushResult = await autoPushChangesToGitHub({
      token: options.apiKeys,
      owner: options.targetOwner,
      repo: options.targetRepo || 'dalek-caan-engine',
      branch: options.targetBranch || 'main',
      commitMessage:
        options.commitMessage ||
        (!options.wenAdversarial
          ? `[DALEK CAAN] Autonomous Self-Enhance -> mutated ${mutationsApplied} file(s)`
          : undefined),
      extraFiles: Array.from(new Set(results.flatMap((r) => r.implementedIntoSystem || []))),
    });
  }
  const lastProvider = results[0]?.provider || 'None';
  const errorsCount = results.filter((r) => Boolean(r.error)).length;
  const allErrored = results.length > 0 && mutationsApplied === 0 && errorsCount === results.length;
  const batchOk = !allErrored;
  const modeTag = dryRun ? '[DRY-RUN] ' : '';
  const summary = `${modeTag}Cycles: ${results.length}, Applied: ${mutationsApplied}, Saved Counter-Patches: ${savedCounterPatchesCount}, Errors: ${errorsCount}, DryRun: ${dryRun}`;

  writeHeartbeat(
    {
      timestamp: finishedAt,
      ok: batchOk,
      cyclesRun: results.length,
      mutationsApplied,
      dryRun,
      llmAvailable: externalLlmAvailable,
      errorsCount,
      provider: lastProvider,
      summary,
    },
    projectRoot
  );

  return {
    ok: batchOk,
    startedAt,
    finishedAt,
    cyclesAttempted: results.length,
    mutationsApplied,
    savedCounterPatchesCount,
    tournamentCandidates:
      typeof options.tournamentCandidates === 'number' ? options.tournamentCandidates : undefined,
    dryRun,
    llmAvailable: externalLlmAvailable,
    integrityProbe,
    lineageSummary: getDgmLineageSummary(projectRoot),
    intelligenceSummary,
    githubPushResult,
    results,
  };
}
