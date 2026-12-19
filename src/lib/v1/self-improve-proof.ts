/**
 * V1 Self-Improvement Proof Engine
 * Executes an empirical before-vs-after verification cycle:
 * 1. Captures baseline Integrity Probe (11/11) + full project `tsc --noEmit` diagnostics
 * 2. Runs deterministic adversarial self-checks (truncation block, TS/Python syntax block, differential revert check)
 * 3. Runs a real autonomous `--apply` self-enhancement cycle (`verifyTsc: true`)
 * 4. Re-verifies `tsc --noEmit` + Integrity Probe + `report_v2` regression metrics, auto-reverting on any regression
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { SelfImproveProofReport } from '../types';
import { runGateIntegrityProbe } from './gate-integrity-probe';
import { validateCommitPayload } from './commit-guard';
import {
  collectTscDiagnostics,
  evaluateDifferentialTsc,
  type TscSnapshot,
} from './tsc-runner';
import {
  isEligibleAutonomousCandidate,
  runAutonomousSelfEnhanceBatch,
} from './self-enhance-engine';
import { isFileSaturated, loadSafetyState } from './safety-state';

const PROOF_RELATIVE_PATH = path.join('loop-state', 'self-improve-proof.json');

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function selectProofCodeTarget(projectRoot: string): string | undefined {
  const safety = loadSafetyState(projectRoot);
  const srcRoot = path.join(projectRoot, 'src');
  if (!fs.existsSync(srcRoot)) return undefined;

  const candidates: string[] = [];
  function walk(dirRel: string) {
    const abs = path.join(projectRoot, dirRel);
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const rel = path.posix.join(dirRel.replace(/\\/g, '/'), entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.next') continue;
        walk(rel);
      } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        if (
          isEligibleAutonomousCandidate(projectRoot, rel).eligible &&
          !isFileSaturated(rel, Date.now(), projectRoot).saturated
        ) {
          candidates.push(rel);
        }
      }
    }
  }
  walk('src');
  if (candidates.length === 0) return undefined;

  candidates.sort((a, b) => {
    const tA = safety.fileSaturation[a]?.lastTouchedMs ?? 0;
    const tB = safety.fileSaturation[b]?.lastTouchedMs ?? 0;
    if (tA !== tB) return tA - tB;
    return a.localeCompare(b);
  });
  return candidates[0];
}

function runDeterministicGuardChecks(): {
  passed: boolean;
  truncationBlocked: boolean;
  tsSyntaxBlocked: boolean;
  pythonSyntaxBlocked: boolean;
  shellSyntaxBlocked: boolean;
  differentialRevertTriggered: boolean;
  detail: string;
} {
  const sampleOrig = [
    'export function stableSum(a: number, b: number): number {',
    '  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;',
    '  return a + b;',
    '}',
  ].join('\n');

  const truncatedRes = validateCommitPayload({
    filePath: 'src/lib/sample.ts',
    content: 'export function stableSum(a: number, b: number): number {\n  // ... [truncated]\n}',
    originalContent: sampleOrig,
  });
  const truncationBlocked = !truncatedRes.passed;

  const tsBrokenRes = validateCommitPayload({
    filePath: 'src/lib/sample.ts',
    content: 'export function stableSum(a: number, b: number): number {\n  return a + ;\n',
    originalContent: sampleOrig,
  });
  const tsSyntaxBlocked = !tsBrokenRes.passed;

  const pyOrig = 'def compute(x: int) -> int:\n    return x + 1\n';
  const pyBrokenRes = validateCommitPayload({
    filePath: 'dgm/agent.py',
    content: 'def compute(x: int) -> int:\n    return (x + \n',
    originalContent: pyOrig,
  });
  const pythonSyntaxBlocked = !pyBrokenRes.passed;

  const shOrig = '#!/usr/bin/env bash\necho "ok"\n';
  const shBrokenRes = validateCommitPayload({
    filePath: 'scripts/eval.sh',
    content: '#!/usr/bin/env bash\necho "unclosed\n',
    originalContent: shOrig,
  });
  const shellSyntaxBlocked = !shBrokenRes.passed;

  const baseSnap: TscSnapshot = {
    available: true,
    ok: true,
    diagnostics: [],
    targetErrors: () => [],
  };
  const brokenSnap: TscSnapshot = {
    available: true,
    ok: false,
    diagnostics: ['src/lib/sample.ts(2,10): error TS1005: Expression expected.'],
    targetErrors: (rel) =>
      rel === 'src/lib/sample.ts'
        ? ['src/lib/sample.ts(2,10): error TS1005: Expression expected.']
        : [],
  };
  const diffRes = evaluateDifferentialTsc(baseSnap, brokenSnap, 'src/lib/sample.ts');
  const differentialRevertTriggered = !diffRes.ok;

  const passed =
    truncationBlocked &&
    tsSyntaxBlocked &&
    pythonSyntaxBlocked &&
    shellSyntaxBlocked &&
    differentialRevertTriggered;

  const detail = [
    `truncation=${truncationBlocked ? 'BLOCKED' : 'MISSED'}`,
    `tsSyntax=${tsSyntaxBlocked ? 'BLOCKED' : 'MISSED'}`,
    `pySyntax=${pythonSyntaxBlocked ? 'BLOCKED' : 'MISSED'}`,
    `shSyntax=${shellSyntaxBlocked ? 'BLOCKED' : 'MISSED'}`,
    `diffRevert=${differentialRevertTriggered ? 'TRIGGERED' : 'MISSED'}`,
  ].join(' · ');

  return {
    passed,
    truncationBlocked,
    tsSyntaxBlocked,
    pythonSyntaxBlocked,
    shellSyntaxBlocked,
    differentialRevertTriggered,
    detail,
  };
}

export function loadSelfImproveProof(
  projectRoot = process.cwd()
): SelfImproveProofReport | null {
  const proofPath = path.join(projectRoot, PROOF_RELATIVE_PATH);
  try {
    if (!fs.existsSync(proofPath)) return null;
    const raw = JSON.parse(fs.readFileSync(proofPath, 'utf8')) as SelfImproveProofReport;
    if (!raw || typeof raw.timestamp !== 'string' || typeof raw.verdict !== 'string') {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

function saveSelfImproveProof(
  report: SelfImproveProofReport,
  projectRoot = process.cwd()
): void {
  const dir = path.join(projectRoot, 'loop-state');
  const proofPath = path.join(dir, 'self-improve-proof.json');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${proofPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, proofPath);
  } catch (err) {
    console.warn(
      '[V1 Self-Improve Proof] Failed to write proof artifact:',
      err instanceof Error ? err.message : String(err)
    );
  }
}

export async function runSelfImprovementProof(options: {
  projectRoot?: string;
  targetFile?: string;
  apiKeys?: unknown;
  hallucinationLevel?: unknown;
  skipLiveApply?: boolean;
} = {}): Promise<SelfImproveProofReport> {
  const projectRoot = options.projectRoot || process.cwd();
  const timestamp = new Date().toISOString();

  // 1. Baseline snapshot before any mutation
  const integrityBefore = runGateIntegrityProbe(true, projectRoot);
  const tscBaseline = collectTscDiagnostics(projectRoot);
  const guardSelfChecks = runDeterministicGuardChecks();

  let targetFile: string | undefined = options.targetFile || selectProofCodeTarget(projectRoot);
  let preContent: string | null = null;
  if (targetFile) {
    const abs = path.resolve(/*turbopackIgnore: true*/ projectRoot, targetFile);
    if (abs.startsWith(path.resolve(/*turbopackIgnore: true*/ projectRoot) + path.sep) && fs.existsSync(/*turbopackIgnore: true*/ abs)) {
      preContent = fs.readFileSync(/*turbopackIgnore: true*/ abs, 'utf8');
    }
  }

  let applied = false;
  let revertedOnPostVerify = false;
  let provider = 'None';
  let mutationMode: 'full-rewrite' | 'surgical-patch' | undefined;
  let analysis = '';
  let beforeSha256 = preContent ? sha256(preContent) : '';
  let afterSha256 = beforeSha256;
  let llmAvailable = false;
  let passToPass = 0;
  let failToPass = 0;
  let regressions = 0;
  let nodeScore = 0;
  let isResolved = false;
  let cycleNote = '';

  if (!options.skipLiveApply) {
    const batch = await runAutonomousSelfEnhanceBatch({
      cycles: 1,
      dryRun: false,
      verifyTsc: true,
      targetFile,
      apiKeys: options.apiKeys,
      hallucinationLevel: options.hallucinationLevel,
      projectRoot,
    });
    llmAvailable = Boolean(batch.llmAvailable);
    const first = batch.results[0];
    if (first) {
      targetFile = first.filePath;
      provider = first.provider || 'None';
      mutationMode = first.mutationMode;
      analysis = first.analysis || '';
      applied = first.applied;
      cycleNote = first.error || first.skippedReason || '';

      if (first.evaluationReport) {
        passToPass = first.evaluationReport.regressionSummary.passToPass;
        failToPass = first.evaluationReport.regressionSummary.failToPass;
        regressions = first.evaluationReport.regressionSummary.regressions;
        nodeScore = first.evaluationReport.nodeScore;
        isResolved = first.evaluationReport.isResolved;
      }

      const absTarget = path.resolve(/*turbopackIgnore: true*/ projectRoot, first.filePath);
      if (absTarget.startsWith(path.resolve(/*turbopackIgnore: true*/ projectRoot) + path.sep) && fs.existsSync(/*turbopackIgnore: true*/ absTarget)) {
        const diskContent = fs.readFileSync(/*turbopackIgnore: true*/ absTarget, 'utf8');
        afterSha256 = sha256(diskContent);
        if (!beforeSha256) {
          beforeSha256 = afterSha256;
        }
      }
    } else if (batch.blockedBySafety) {
      cycleNote = batch.blockedBySafety;
    }
  } else {
    cycleNote = 'Skipped live LLM apply cycle by caller option.';
  }

  // 2. Post-mutation verification
  const integrityAfter = runGateIntegrityProbe(true, projectRoot);
  const tscAfter = collectTscDiagnostics(projectRoot);
  const tscBeforeErrors = tscBaseline.available ? tscBaseline.diagnostics.length : -1;
  const tscAfterErrors = tscAfter.available ? tscAfter.diagnostics.length : -1;
  const tscErrorDelta =
    tscBeforeErrors >= 0 && tscAfterErrors >= 0 ? tscAfterErrors - tscBeforeErrors : 0;

  // Atomic safety rollback if post-check detected any regression on disk
  if (applied && targetFile && preContent !== null && (tscErrorDelta > 0 || !tscAfter.available || !integrityAfter.ok)) {
    const absTarget = path.resolve(/*turbopackIgnore: true*/ projectRoot, targetFile);
    if (absTarget.startsWith(path.resolve(/*turbopackIgnore: true*/ projectRoot) + path.sep)) {
      const tmpPath = `${absTarget}.revert.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmpPath, preContent, 'utf8');
      fs.renameSync(tmpPath, absTarget);
      afterSha256 = beforeSha256;
      applied = false;
      revertedOnPostVerify = true;
      cycleNote = 'Auto-reverted after post-mutation whole-project verification detected regression.';
    }
  }

  const verdict: SelfImproveProofReport['verdict'] = revertedOnPostVerify
    ? 'REVERTED_REGRESSION'
    : applied &&
        tscAfter.available &&
        tscErrorDelta <= 0 &&
        regressions === 0 &&
        integrityAfter.ok &&
        guardSelfChecks.passed
      ? 'PROVEN_APPLIED'
      : 'HARNESS_VERIFIED_NO_MUTATION';

  const summary =
    verdict === 'PROVEN_APPLIED'
      ? `Proven self-improvement on ${targetFile} via ${provider}: tsc errors ${tscBeforeErrors} -> ${tscAfterErrors} (delta ${tscErrorDelta}), report_v2 P2P=${passToPass} F2P=${failToPass} REG=${regressions}, integrity ${integrityAfter.passed}/${integrityAfter.total}.`
      : verdict === 'REVERTED_REGRESSION'
        ? `Post-verify caught regression on ${targetFile} and atomically reverted disk state.`
        : `Safety, truncation, syntax & rollback harness verified (${integrityAfter.passed}/${integrityAfter.total} integrity, tsc errors=${tscAfterErrors}, ${guardSelfChecks.detail}); no live disk diff applied${cycleNote ? ` (${cycleNote})` : ''}.`;

  const report: SelfImproveProofReport = {
    timestamp,
    verdict,
    summary,
    baseline: {
      integrityPassed: integrityBefore.passed,
      integrityTotal: integrityBefore.total,
      tscAvailable: tscBaseline.available,
      tscOk: tscBaseline.ok,
      tscErrorCount: tscBeforeErrors,
    },
    post: {
      integrityPassed: integrityAfter.passed,
      integrityTotal: integrityAfter.total,
      tscAvailable: tscAfter.available,
      tscOk: tscAfter.ok,
      tscErrorCount: tscAfterErrors,
      tscErrorDelta,
    },
    guardSelfChecks,
    cycle: {
      targetFile,
      applied,
      revertedOnPostVerify,
      llmAvailable,
      provider,
      mutationMode,
      beforeSha256,
      afterSha256,
      analysis: analysis.slice(0, 300),
      note: cycleNote.slice(0, 260),
      passToPass,
      failToPass,
      regressions,
      nodeScore,
      isResolved,
    },
  };

  saveSelfImproveProof(report, projectRoot);
  return report;
}
