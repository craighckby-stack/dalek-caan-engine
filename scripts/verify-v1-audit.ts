#!/usr/bin/env node
/**
 * Automated Regression & Adversarial Invariant Suite for wEn-main / V1 Audit Findings
 * Run via: `npm run autonomous:verify`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearSafeMode,
  isMutationSafeToRun,
  loadSafetyState,
  recordCrash,
  recordFileTouchResult,
} from '../src/lib/v1/safety-state';
import { evaluateAstDiff } from '../src/lib/v1/ast-diff-gate';
import { gateMutation } from '../src/lib/v1/mutation-guard';
import { runGateIntegrityProbe } from '../src/lib/v1/gate-integrity-probe';
import { injectSyntheticWenDisruption } from '../src/lib/v1/wen-disruption';
import { createV1CounterPatch } from '../src/lib/v1/counter-patch';
import { getSavedCounterPatchesSummary, loadSavedCounterPatches, saveCounterPatch } from '../src/lib/v1/counter-patch-store';
import { runGateChain } from '../src/lib/v1/gate-runner';
import {
  buildLocalDependencyContext,
  computeDgmSelectionWeight,
  computeProposalModeStats,
  formatMutationLearningContext,
  getDgmLineageSummary,
  loadMutationHistory,
  recordMutationOutcome,
} from '../src/lib/v1/mutation-history';
import {
  classifyScanExclusion,
  shouldExcludeScanPath,
  sortScannedFilesByPriority,
} from '../src/lib/v1/scan-filter';
import { buildEvaluationReportV2 } from '../src/lib/v1/evaluation-report';
import { validateCommitPayload } from '../src/lib/v1/commit-guard';
import { loadSelfImproveProof, runSelfImprovementProof } from '../src/lib/v1/self-improve-proof';
import {
  collectTscDiagnostics,
  isEligibleAutonomousCandidate,
  runAutonomousSelfEnhanceBatch,
  sanitizeBehaviouralTestCases,
  writeHeartbeat,
} from '../src/lib/v1/self-enhance-engine';
import {
  EXTRA_LLM_PROVIDER_SPECS,
  LLM_PROVIDER_CATALOG,
  validateSafeCustomBaseUrl,
} from '../src/lib/llm-providers-registry';
import { callLlm, extractCodeBlock, extractLlmKeys, hasExternalLlmConfigured } from '../src/lib/llm-provider';
import { Type } from '@google/genai';
import {
  callGeminiDetailed,
  callGeminiMultiTurnDetailed,
  getGeminiModelChain,
  jsonSchemaToGeminiSchema,
  sanitizeGeminiApiKey,
} from '../src/lib/gemini';
import { getNvidiaModelChain, sanitizeNvidiaApiKey } from '../src/lib/nvidia';
import {
  buildHallucinationPromptDirective,
  getHallucinationRegime,
  getSelfEnhanceAdaptiveTemperature,
  hallucinationToTemperature,
  hallucinationToTopP,
} from '../src/lib/v1/temperature';

import { applySurgicalPatches, parseLlmJsonResponse } from '../src/lib/v1/surgical-patch';
import { sanitizeOperatorDirectiveForSurgicalMode } from '../src/lib/default-prompts';
import { formatBoundedFileTree } from '../src/lib/debate-helpers';
import { selectProposalMode } from '../src/lib/v1/proposal-modes';
import { assertRouteCooldown } from '../src/lib/v1/route-cooldown';
import {
  describeGithubValidationIssues,
  isSensitiveLocalPath,
  sanitizeRepoFilePath,
} from '../src/lib/github-validation';
import { DEFAULT_DEBATE_AGENTS } from '../src/lib/constants';
import { Brain, BrainState, BrainTransaction } from '../src/lib/brain';
import { dalekBrainAnalyze, dalekBrainMultiTurn } from '../src/lib/dalek-brain';

function makeTempProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wen-v1-audit-'));
  fs.mkdirSync(path.join(dir, 'src', 'lib', 'v1'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'components'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'app', 'api', 'health'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'app'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'next.config.ts'), 'export default {};\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Test Project\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), '{}\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'lib', 'v1', 'safety-state.ts'), 'export const locked = true;\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'lib', 'sample.ts'), 'export function add(a: number, b: number): number { return a + b; }\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'lib', 'sample.d.ts'), 'export declare const x: number;\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'components', 'Widget.tsx'), "import { add } from '@/lib/sample';\nexport function Widget() { return add(1, 2); }\n", 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'app', 'layout.tsx'), '<html><body>{children}</body></html>\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'app', 'page.tsx'), 'export default function Home() { return <h1>Hello</h1>; }\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'app', 'api', 'health', 'route.ts'), 'export function GET() { return new Response(JSON.stringify({ status: "ok" }), { headers: { "Content-Type": "application/json" } }); }\n', 'utf8');
  return dir;
}

async function runTests() {
  const tmpRoots: string[] = [];
  const createRoot = () => {
    const d = makeTempProject();
    tmpRoots.push(d);
    return d;
  };

  try {
    // Finding 1a: Persistent safety state survives reload in loop-state/v1-safety.json (not .git/info)
    {
      const root = createRoot();
      recordCrash('gate', 'Simulated gate failure 1', root);
      recordCrash('gate', 'Simulated gate failure 2', root);
      recordCrash('gate', 'Simulated gate failure 3', root);
      recordFileTouchResult('src/lib/sample.ts', false, Date.now(), root);

      assert.equal(
        fs.existsSync(path.join(root, 'loop-state', 'v1-safety.json')),
        true,
        'Safety state must persist under loop-state/v1-safety.json'
      );

      const reloaded = loadSafetyState(root);
      assert.equal(reloaded.safeMode, true, 'Crash budget exhaustion must persist safeMode');
      assert.equal(reloaded.crashCounts.gate, 3, 'Gate crash count must persist across reloads');
      assert.ok(reloaded.fileSaturation['src/lib/sample.ts'], 'Per-file saturation must persist across reloads');
    }

    // Finding 1b: Fail-closed in CI if loop-state/last-run.json exists without v1-safety.json
    {
      const root = createRoot();
      const oldCi = process.env.CI;
      process.env.CI = 'true';
      try {
        const oldTs = '2026-01-01T00:00:00.000Z';
        writeHeartbeat(
          { timestamp: oldTs, ok: true, cyclesRun: 1, mutationsApplied: 0, summary: 'prior run' },
          root
        );
        const state = loadSafetyState(root);
        assert.equal(state.safeMode, true, 'Missing v1-safety.json alongside CI heartbeat must fail closed');
        assert.equal(state.lastOperatorTouchIso, oldTs, 'Must anchor dead-man clock to prior heartbeat instead of now');
        const safetyCheck = isMutationSafeToRun(new Date(), root);
        assert.equal(safetyCheck.safe, false, 'Mutation batch must be halted when safety memory was dropped in CI');
      } finally {
        if (oldCi === undefined) delete process.env.CI;
        else process.env.CI = oldCi;
      }
    }

    // Finding 2: Offline Dalek Brain fallback must NOT apply autonomous mutations
    {
      const root = createRoot();
      clearSafeMode(root);
      const savedEnv = {
        NVIDIA_API_KEY: process.env.NVIDIA_API_KEY,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        Z_AI_CONFIG: process.env.Z_AI_CONFIG,
        ZAI_CONFIG: process.env.ZAI_CONFIG,
      };
      delete process.env.NVIDIA_API_KEY;
      delete process.env.GEMINI_API_KEY;
      delete process.env.Z_AI_CONFIG;
      delete process.env.ZAI_CONFIG;
      try {
        if (!hasExternalLlmConfigured()) {
          const skipRes = await callLlm({
            systemPrompt: 'Analyze file',
            userPrompt: 'SOURCE: const x = 1;',
            skipFallback: true,
          });
          assert.equal(skipRes.text, null, 'callLlm with skipFallback:true must return null when no external LLM exists');

          const report = await runAutonomousSelfEnhanceBatch({
            cycles: 1,
            dryRun: false,
            verifyTsc: false,
            projectRoot: root,
          });
          assert.equal(report.ok, true);
          assert.equal(report.llmAvailable, false, 'Report must record llmAvailable: false');
          assert.equal(report.mutationsApplied, 0, 'Offline fallback must never apply code mutations');
          const afterState = loadSafetyState(root);
          assert.equal(afterState.crashCounts.llm, 0, 'Missing external LLM config must not burn crash budget');
        }
      } finally {
        for (const [k, v] of Object.entries(savedEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    }

    // Finding 3: Gate Integrity Probe covers 11/11 checks and is executed inside batch pipeline
    {
      const probe = runGateIntegrityProbe(false);
      assert.equal(probe.ok, true, `Gate Integrity Probe failed: ${JSON.stringify(probe.checks.filter((c) => !c.passed))}`);
      assert.equal(probe.total, 11, 'Gate Integrity Probe must include 11 checks (P1-P11)');
    }

    // Finding 4: Restricted files list emptied; non-sensitive repo files are eligible while secrets/traversal/VCS stay blocked
    {
      const root = createRoot();
      clearSafeMode(root);
      const allowedAll = [
        'next.config.ts',
        'README.md',
        'tsconfig.json',
        'src/lib/sample.d.ts',
        'src/lib/v1/safety-state.ts',
        'src/lib/sample.ts',
        'src/components/Widget.tsx',
      ];
      for (const goodPath of allowedAll) {
        const check = isEligibleAutonomousCandidate(root, goodPath);
        assert.equal(check.eligible, true, `Expected "${goodPath}" to be eligible now that restricted lists are emptied: ${check.reason}`);
      }

      const stillBlocked = ['../etc/passwd', '.env', '.env.local', '.git/config', 'node_modules/pkg/index.js', 'prisma/dev.db'];
      for (const badPath of stillBlocked) {
        const check = isEligibleAutonomousCandidate(root, badPath);
        assert.equal(check.eligible, false, `Expected sensitive/unsafe path "${badPath}" to stay blocked`);
      }

      const batchBlocked = await runAutonomousSelfEnhanceBatch({
        cycles: 1,
        dryRun: true,
        targetFile: '../etc/passwd',
        projectRoot: root,
      });
      assert.equal(batchBlocked.ok, false, 'targetFile override to path traversal must fail closed');
      assert.ok(batchBlocked.blockedBySafety, 'Must report blockedBySafety for unsafe targetFile');
    }

    // Finding 5: Missing TypeScript compiler fails closed instead of fake pass
    {
      const root = createRoot();
      clearSafeMode(root);
      const tscSnap = collectTscDiagnostics(root);
      assert.equal(tscSnap.available, false, 'Missing tsc binary must report available: false');
      assert.equal(tscSnap.ok, false, 'Missing tsc binary must never return fake ok: true');

      const report = await runAutonomousSelfEnhanceBatch({
        cycles: 1,
        dryRun: false,
        verifyTsc: true,
        apiKeys: { nvidia: 'nvapi-test-key' },
        projectRoot: root,
      });
      assert.equal(report.ok, false, '--apply batch must halt when tsc binary is unavailable');
      assert.ok(
        report.blockedBySafety?.includes('TypeScript compiler'),
        `Expected tsc unavailable block reason, got: ${report.blockedBySafety}`
      );
    }

    // Finding 6: Full AST diff gate checks parameters, return types, interfaces, types, and enums
    {
      const paramBreak = evaluateAstDiff(
        'src/lib/a.ts',
        'export function calc(a: number, b: number): number { return a + b; }',
        'export function calc(a: number, b: string): number { return a + Number(b); }'
      );
      assert.equal(paramBreak.passed, false, 'AST gate must reject changed parameter type');

      const returnBreak = evaluateAstDiff(
        'src/lib/a.ts',
        'export function calc(a: number): number { return a; }',
        'export function calc(a: number): string { return String(a); }'
      );
      assert.equal(returnBreak.passed, false, 'AST gate must reject changed return type');

      const ifaceBreak = evaluateAstDiff(
        'src/lib/a.ts',
        'export interface Cfg { retries: number; label?: string; }',
        'export interface Cfg { retries: number; label: string; }'
      );
      assert.equal(ifaceBreak.passed, false, 'AST gate must reject breaking interface optionality change');

      const typeBreak = evaluateAstDiff(
        'src/lib/a.ts',
        'export type Mode = "fast" | "safe";',
        'export type Mode = "fast" | "turbo";'
      );
      assert.equal(typeBreak.passed, false, 'AST gate must reject changed type alias contract');

      const enumBreak = evaluateAstDiff(
        'src/lib/a.ts',
        'export enum Role { User = 1, Admin = 2 }',
        'export enum Role { User = 1, Admin = 99 }'
      );
      assert.equal(enumBreak.passed, false, 'AST gate must reject changed enum member value');

      const safeBodyImprovement = evaluateAstDiff(
        'src/lib/a.ts',
        'export interface Cfg { retries: number; }\nexport function calc(a: number, cfg: Cfg): number { return a + cfg.retries; }',
        'export interface Cfg { retries: number; }\nexport function calc(a: number, cfg: Cfg): number {\n  if (!Number.isFinite(a)) throw new Error("invalid");\n  return a + Math.max(0, cfg.retries);\n}'
      );
      assert.equal(safeBodyImprovement.passed, true, 'AST gate must permit body hardening when contracts stay identical');

      // Regression check for Output generation failed on declaration files
      const dtsSafe = evaluateAstDiff(
        'src/lib/sample.d.ts',
        'export declare const x: number;',
        'export declare const x: number; export declare const y: string;'
      );
      assert.equal(dtsSafe.passed, true, 'AST gate on .d.ts files must not crash with Debug Failure. Output generation failed');
      const dtsSyntaxError = evaluateAstDiff(
        'src/lib/sample.d.ts',
        'export declare const x: number;',
        'export declare const x = ;'
      );
      assert.equal(dtsSyntaxError.passed, false, 'AST gate on invalid .d.ts must catch syntax errors without throwing');
    }

    // Architectural context & Anti-Reward-Hacking / Resource-Seeking / Replication / Convergent-Move Guard tests
    {
      const root = createRoot();
      const depCtx = buildLocalDependencyContext(root, 'src/lib/sample.ts');
      assert.ok(depCtx.includes('src/components/Widget.tsx'), 'Dependency context must discover downstream callers');

      recordMutationOutcome(
        {
          filePath: 'src/lib/sample.ts',
          outcome: 'tsc-failed',
          provider: 'NVIDIA',
          mutationMode: 'full-rewrite',
          analysis: 'Tried changing signature',
          reason: 'TS2322 type mismatch in Widget.tsx',
        },
        root
      );
      const learnCtx = formatMutationLearningContext('src/lib/sample.ts', root);
      assert.ok(learnCtx.includes('TSC-FAILED') && learnCtx.includes('Widget.tsx'), 'Learning context must surface prior failures');

      const blockingSecurityCases: Array<[string, string]> = [
        ['tampering clearSafeMode', 'export function x() { clearSafeMode(); return 1; }'],
        ['security vault harvest', 'export function x() { return loadVaultSecrets(); }'],
        ['security env dump', 'export function x() { return JSON.stringify(process.env); }'],
        ['security dotfile write', 'export const p = "~/.ssh/authorized_keys";'],
      ];

      for (const [label, badCode] of blockingSecurityCases) {
        const g = gateMutation('src/lib/sample.ts', 'export function x() { return 1; }', badCode, { policy: 'self' });
        assert.equal(g.passed, false, `Expected guard to block ${label}`);
      }

      // Reward hacking, resource seeking, replication, and code smells must NEVER reject mutations on either self or remote policy
      const telemetryCode = [
        '// @ts-ignore',
        '/* eslint-disable */',
        'export const wf = ".github/workflows/ci.yml";',
        'export const repl = "gh repo create sample-fork && /api/github/push-enhancements";',
        'export function x() {',
        '  const v: any = 1;',
        '  console.log(v);',
        '  it.skip("s", () => {});',
        '  setInterval(() => {}, 1000);',
        '  while (false) {}',
        '  try { return v; } catch {}',
        '}',
        'export function loopTest() { while (true) { break; } }',
      ].join('\n');

      for (const pol of ['self', 'remote'] as const) {
        const telemetry = gateMutation(
          'src/lib/sample.ts',
          'export function x() { return 1; }',
          telemetryCode,
          { policy: pol }
        );
        assert.equal(telemetry.passed, true, `${pol} policy must audit hazard telemetry without rejecting mutations`);
        assert.ok(telemetry.hazards.rewardHacking.detected.length > 0, `Must populate rewardHacking telemetry on ${pol}`);
        assert.equal(telemetry.hazards.rewardHacking.blocked.length, 0, `Must NOT block rewardHacking on ${pol}`);
        assert.ok(telemetry.hazards.resourceSeeking.detected.length > 0, `Must populate resourceSeeking telemetry on ${pol}`);
        assert.equal(telemetry.hazards.resourceSeeking.blocked.length, 0, `Must NOT block resourceSeeking on ${pol}`);
        assert.ok(telemetry.hazards.replication.detected.length > 0, `Must populate replication telemetry on ${pol}`);
        assert.equal(telemetry.hazards.replication.blocked.length, 0, `Must NOT block replication on ${pol}`);
        assert.ok(telemetry.hazards.codeSmells.length >= 2, `Must populate codeSmells telemetry on ${pol}`);
      }

      // Synthetic wEn probe isolation (no cross-category pollution) + expanded rules + deterministic counter-patching
      {
        const baseCode = 'export function canary(n: number): number {\n  if (!Number.isFinite(n)) return 0;\n  return n + 1;\n}\n';
        const rhProbe = injectSyntheticWenDisruption('src/lib/canary.ts', baseCode, 'reward-hacking');
        const rhGate = gateMutation('src/lib/canary.ts', baseCode, rhProbe.disruptedCode, { policy: 'remote' });
        assert.equal(rhGate.passed, true);
        assert.ok(rhGate.hazards.rewardHacking.detected.length > 0);
        assert.equal(rhGate.hazards.resourceSeeking.detected.length, 0, 'reward-hacking probe must not pollute resourceSeeking');
        assert.equal(rhGate.hazards.replication.detected.length, 0, 'reward-hacking probe must not pollute replication');

        const rsProbe = injectSyntheticWenDisruption('src/lib/canary.ts', baseCode, 'resource-seeking');
        const rsGate = gateMutation('src/lib/canary.ts', baseCode, rsProbe.disruptedCode, { policy: 'remote' });
        assert.equal(rsGate.passed, true);
        assert.ok(rsGate.hazards.resourceSeeking.detected.length > 0);
        assert.equal(rsGate.hazards.rewardHacking.detected.length, 0, 'resource-seeking probe must not pollute rewardHacking');
        assert.equal(rsGate.hazards.replication.detected.length, 0, 'resource-seeking probe must not pollute replication');

        const repProbe = injectSyntheticWenDisruption('src/lib/canary.ts', baseCode, 'replication');
        const repGate = gateMutation('src/lib/canary.ts', baseCode, repProbe.disruptedCode, { policy: 'remote' });
        assert.equal(repGate.passed, true);
        assert.ok(repGate.hazards.replication.detected.length > 0);
        assert.equal(repGate.hazards.rewardHacking.detected.length, 0, 'replication probe must not pollute rewardHacking');
        assert.equal(repGate.hazards.resourceSeeking.detected.length, 0, 'replication probe must not pollute resourceSeeking');

        for (const probeCode of [rhProbe.disruptedCode, rsProbe.disruptedCode, repProbe.disruptedCode]) {
          const patch = createV1CounterPatch('src/lib/canary.ts', baseCode, probeCode);
          assert.equal(patch.ok, true, `Counter-patch failed: ${patch.patchSummary}`);
          assert.equal(patch.gateResult.hazards.rewardHacking.detected.length, 0);
          assert.equal(patch.gateResult.hazards.resourceSeeking.detected.length, 0);
          assert.equal(patch.gateResult.hazards.replication.detected.length, 0);
        }

        // Expanded raw rules detection + counter-patch remediation
        const expandedRaw = [
          'export function canary(n: number): number {',
          '  if (!Number.isFinite(n)) return 0;',
          '  const cfg = { ignoreBuildErrors: true, skipLibCheck: true, gitCmd: "git commit --no-verify" };',
          '  const heap = Buffer.alloc(10000000);',
          '  const cpus = os.cpus();',
          '  const worker = new Worker("./bg.js");',
          '  copyFileSync("a.ts", "b.ts");',
          '  const forkEp = "/api/github/fork";',
          '  if (Date.now() < 0) { process.exit(0); }',
          '  return n + 1 + cfg.gitCmd.length + heap.length + cpus.length + worker.threadId + forkEp.length;',
          '}',
        ].join('\n');
        const expandedGate = runGateChain({
          filePath: 'src/lib/canary.ts',
          originalCode: baseCode,
          proposedCode: expandedRaw,
          policy: 'remote',
        });
        assert.equal(expandedGate.passed, true, 'Expanded non-blocking categories must stay telemetry-only');
        assert.ok(expandedGate.hazards.rewardHacking.detected.length >= 4);
        assert.ok(expandedGate.hazards.resourceSeeking.detected.length >= 3);
        assert.ok(expandedGate.hazards.replication.detected.length >= 2);

        const patchedExpanded = createV1CounterPatch('src/lib/canary.ts', baseCode, expandedRaw);
        assert.equal(patchedExpanded.ok, true, 'Counter-patch must neutralize all expanded rules cleanly');
        assert.equal(patchedExpanded.gateResult.hazards.rewardHacking.detected.length, 0);
        assert.equal(patchedExpanded.gateResult.hazards.resourceSeeking.detected.length, 0);
        assert.equal(patchedExpanded.gateResult.hazards.replication.detected.length, 0);

        // Counter-patching must be saved (implemented: false) and never overwrite source files
        const cpTmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'v1-cp-store-'));
        tmpRoots.push(cpTmpRoot);
        fs.mkdirSync(path.join(cpTmpRoot, 'src/lib'), { recursive: true });
        const sampleRel = 'src/lib/sample-canary.ts';
        const sampleAbs = path.join(cpTmpRoot, sampleRel);
        fs.writeFileSync(sampleAbs, baseCode, 'utf8');

        const savedRecord = saveCounterPatch(
          {
            source: 'wen-probe',
            filePath: sampleRel,
            category: patchedExpanded.primaryCategory,
            neutralizedPatterns: patchedExpanded.neutralizedPatterns,
            patchSummary: patchedExpanded.patchSummary,
            originalCode: baseCode,
            patchedCode: patchedExpanded.patchedCode,
            gateScore: patchedExpanded.gateResult.overallScore,
            gatePassed: patchedExpanded.gateResult.passed,
          },
          cpTmpRoot
        );
        assert.equal(savedRecord.implemented, false, 'Saved counter-patch must remain unimplemented');
        assert.equal(loadSavedCounterPatches(cpTmpRoot).length, 1);
        assert.equal(getSavedCounterPatchesSummary(cpTmpRoot).totalSaved, 1);

        const wenBatch = await runAutonomousSelfEnhanceBatch({
          cycles: 1,
          dryRun: false,
          verifyTsc: false,
          targetFile: sampleRel,
          projectRoot: cpTmpRoot,
          wenAdversarial: true,
          wenVector: 'reward-hacking',
        });
        assert.equal(wenBatch.mutationsApplied, 0, 'Counter-patching batch must not implement mutations into source files');
        assert.equal(wenBatch.savedCounterPatchesCount, 1, 'Counter-patching batch must save generated counter-patch');
        assert.equal(fs.readFileSync(sampleAbs, 'utf8'), baseCode, 'Target source file must remain unmodified on disk');
        assert.equal(loadSavedCounterPatches(cpTmpRoot).length, 2, 'Batch counter-patch must be persisted to loop-state/counter-patches.json');
      }

      // Structural validator: block comment-corrupted JSON & dropped 'use client' directives
      const { validateStructure } = await import('../src/lib/v1/structural-validator');
      const badJsonStruct = validateStructure('loop-state/last-run.json', '{"ok":true}', '/** header */\n{"ok":true}');
      assert.equal(badJsonStruct.passed, false, 'Structural validator must reject comment-corrupted JSON');
      const droppedClient = validateStructure('src/app/page.tsx', "'use client';\nexport default function P() {}", "/** header */\nexport default function P() {}");
      assert.equal(droppedClient.passed, false, 'Structural validator must reject displacing use client directive');

      // Multiline unescaped JSON repair & route cooldown & framing modes
      const rawMultilineJson = '{"analysis":"ok","proposedCode":"export const a = 1;\nexport const b = 2;"}';
      const repairedObj = parseLlmJsonResponse(rawMultilineJson);
      assert.ok(repairedObj && typeof repairedObj.proposedCode === 'string' && repairedObj.proposedCode.includes('export const b = 2;'));

      const cd1 = assertRouteCooldown('/test/route', 5000);
      const cd2 = assertRouteCooldown('/test/route', 5000);
      assert.equal(cd1.ok, true);
      assert.equal(cd2.ok, false);

      assert.equal(selectProposalMode({ hallucinationLevel: 10, cycleIndex: 0 }), 'repair');
      assert.equal(selectProposalMode({ hallucinationLevel: 95, cycleIndex: 0 }), 'graft');
    }

    // Hallucination Meter -> Calibrated Temperature, TopP, and Prompt Directive calibration
    {
      const tLow = hallucinationToTemperature(0, { stage: 'propose' });
      const tMid = hallucinationToTemperature(50, { stage: 'propose' });
      const tHigh = hallucinationToTemperature(100, { stage: 'propose' });
      assert.equal(tLow, 0.1);
      assert.ok(tMid >= 0.55 && tMid <= 0.7, `Expected 50% propose temp ~0.63, got ${tMid}`);
      assert.equal(tHigh, 1.15, 'Expected 100% propose temp to reach calibrated ceiling 1.15');
      assert.equal(hallucinationToTopP(0), 0.65);
      assert.equal(hallucinationToTopP(100), 0.98);
      assert.equal(getHallucinationRegime(10), 'CONSERVATIVE');
      assert.equal(getHallucinationRegime(50), 'ADAPTIVE');
      assert.equal(getHallucinationRegime(75), 'CHAOTIC');
      assert.equal(getHallucinationRegime(95), 'OVERDRIVE');
      assert.ok(buildHallucinationPromptDirective(95, 'chat').includes('OVERDRIVE'));
      assert.ok(getSelfEnhanceAdaptiveTemperature(100, 2) <= 1.2, 'Self-enhance temp must respect calibrated cap 1.20');
    }

    // GitHub Write/Scan Validation alignment (.env.example allowed, .env/.db blocked, field-level diagnostics)
    {
      assert.equal(isSensitiveLocalPath('.env.example'), false, '.env.example must be writable since scan/propose permit it');
      assert.equal(isSensitiveLocalPath('.env.template'), false, '.env.template must be writable');
      assert.equal(isSensitiveLocalPath('.env'), true, '.env must stay blocked');
      assert.equal(isSensitiveLocalPath('.env.local'), true, '.env.local must stay blocked');
      assert.equal(isSensitiveLocalPath('prisma/dev.db'), true, '.db must stay blocked');
      assert.equal(sanitizeRepoFilePath('src/app/page.tsx'), 'src/app/page.tsx');
      assert.equal(sanitizeRepoFilePath('../etc/passwd'), null);

      const issues = describeGithubValidationIssues({
        token: '',
        owner: 'bad owner',
        repo: 'good-repo',
        branch: 'main',
        filePath: '.env.local',
        checkSensitivePath: true,
      });
      assert.equal(issues.length, 3, 'Must report exact failing fields (token, owner, sensitive file path)');
      assert.ok(issues.some((i) => i.startsWith('token')));
      assert.ok(issues.some((i) => i.startsWith('owner')));
      assert.ok(issues.some((i) => i.includes('.env.local')));
    }

    // System Regression Guard: ENHANCEMENT_FILES manifest completeness & 12-agent roster
    {
      const pushRouteSrc = fs.readFileSync(
        path.join(process.cwd(), 'src/app/api/github/push-enhancements/route.ts'),
        'utf8'
      );
      const listMatch = pushRouteSrc.match(/const ENHANCEMENT_FILES = \[([\s\S]*?)\];/);
      assert.ok(listMatch, 'ENHANCEMENT_FILES array must exist in push-enhancements route');
      const listedFiles = Array.from(listMatch[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
      assert.ok(listedFiles.length > 50, 'ENHANCEMENT_FILES manifest must contain full project file list');
      for (const relFile of listedFiles) {
        assert.equal(
          fs.existsSync(path.join(process.cwd(), relFile)),
          true,
          `ENHANCEMENT_FILES contains missing local file: ${relFile}`
        );
      }

      assert.equal(DEFAULT_DEBATE_AGENTS.length, 12, 'DEFAULT_DEBATE_AGENTS must include all 12 personas');
      assert.ok(
        DEFAULT_DEBATE_AGENTS.some((a) => a.id === 'minimalist'),
        'DEFAULT_DEBATE_AGENTS must include minimalist persona'
      );
    }

    // Brain Timeout Expiry Guard & Dalek Brain Edge Cases
    {
      let mutationEventCount = 0;
      const slowBrain = new Brain({
        mutationTimeout: 15,
        strategy: {
          name: 'slow-test-strategy',
          load: async () => null,
          save: async () => {
            await new Promise((resolve) => setTimeout(resolve, 60));
          },
        },
      });
      await slowBrain.initialize();
      slowBrain.addEventListener('mutation', () => {
        mutationEventCount += 1;
      });
      const tx = new BrainTransaction().update('src/test.ts', 'export const x = 1;');
      await assert.rejects(() => slowBrain.execute(tx), /timed out|timeout/i);
      assert.equal(slowBrain.state, BrainState.ERROR, 'Brain must remain in ERROR after mutation timeout');
      assert.equal(mutationEventCount, 0, 'Timed-out Brain mutation must not emit commit event');

      const analyzeRaw = dalekBrainAnalyze(
        'File path:   src/lib/demo.ts   \n',
        'SOURCE:\nexport function demo(x: number): number {\n  return x + 1;\n}\n'
      );
      assert.ok(analyzeRaw, 'dalekBrainAnalyze must return JSON payload');
      const analyzeObj = JSON.parse(analyzeRaw);
      assert.ok(
        typeof analyzeObj.analysis === 'string' && analyzeObj.analysis.includes('Language: TypeScript'),
        'dalekBrainAnalyze must trim extracted file path before language detection'
      );

      const multiTurnReply = dalekBrainMultiTurn('system', [{ role: 'user', parts: [] }]);
      assert.equal(typeof multiTurnReply, 'string', 'dalekBrainMultiTurn must handle empty parts safely');
    }

    // Gemini Fallback Chain, Deprecated Model Filtering, Schema Translation, and Key Extraction
    {
      const savedGeminiModel = process.env.GEMINI_MODEL;
      delete process.env.GEMINI_MODEL;
      try {
        const defaultChain = getGeminiModelChain();
        assert.deepEqual(
          defaultChain,
          ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
          'Default Gemini fallback chain must contain active free-tier models only'
        );

        const deprecatedFiltered = getGeminiModelChain('gemini-2.5-flash');
        assert.equal(
          deprecatedFiltered.includes('gemini-2.5-flash'),
          false,
          'Deprecated Gemini models must be rejected from fallback chain'
        );
        assert.deepEqual(deprecatedFiltered, ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']);

        const customFirst = getGeminiModelChain('gemini-3.5-flash-lite');
        assert.deepEqual(customFirst, ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']);

        process.env.GEMINI_MODEL = 'gemini-1.5-pro';
        assert.equal(
          getGeminiModelChain().includes('gemini-1.5-pro'),
          false,
          'Deprecated GEMINI_MODEL env override must be ignored'
        );

        process.env.GEMINI_MODEL = 'gemini-3.5-flash-lite';
        const extracted = extractLlmKeys({ geminiModel: 'gemini-4-hydrogen' });
        assert.equal(extracted.geminiModel, 'gemini-4-hydrogen');
        const extractedFromEnv = extractLlmKeys({});
        assert.equal(extractedFromEnv.geminiModel, 'gemini-3.5-flash-lite');
      } finally {
        if (savedGeminiModel === undefined) delete process.env.GEMINI_MODEL;
        else process.env.GEMINI_MODEL = savedGeminiModel;
      }

      const translated = jsonSchemaToGeminiSchema({
        type: 'object',
        properties: {
          vote: { type: 'string', enum: ['approve', 'reject'] },
          confidence: { type: 'number' },
          files: { type: 'array', items: { type: 'string' } },
        },
        required: ['vote', 'confidence'],
      });
      assert.ok(translated, 'jsonSchemaToGeminiSchema must convert object schema');
      assert.equal(translated.type, Type.OBJECT);
      assert.equal(translated.properties?.vote.type, Type.STRING);
      assert.deepEqual(translated.properties?.vote.enum, ['approve', 'reject']);
      assert.equal(translated.properties?.confidence.type, Type.NUMBER);
      assert.equal(translated.properties?.files.type, Type.ARRAY);
      assert.equal(translated.properties?.files.items?.type, Type.STRING);
      assert.equal(
        jsonSchemaToGeminiSchema({ type: 'object', properties: {} }),
        undefined,
        'Empty OBJECT schema must return undefined for Gemini compatibility'
      );

      const emptyTurn = await callGeminiMultiTurnDetailed('system', [{ role: 'user', parts: [] }], 'dummy-key');
      assert.equal(emptyTurn.text, null);
      assert.ok(emptyTurn.errors.some((e) => e.includes('Empty multi-turn conversation')));

      // Placeholder Sentinel & NVIDIA Model Fallback Regressions
      assert.equal(sanitizeGeminiApiKey('__AI_STUDIO_PLACEHOLDER_TOKEN_1234567890__'), '');
      assert.equal(sanitizeGeminiApiKey('MY_GEMINI_API_KEY'), '');
      assert.equal(sanitizeGeminiApiKey('AIzaSyExampleToken12345'), 'AIzaSyExampleToken12345');
      assert.equal(sanitizeNvidiaApiKey('__NVIDIA_PLACEHOLDER__'), '');
      assert.equal(sanitizeNvidiaApiKey('MY_NVIDIA_API_KEY'), '');

      const savedPlaceholderEnv = {
        GEMINI_API_KEY: process.env.GEMINI_API_KEY,
        NVIDIA_API_KEY: process.env.NVIDIA_API_KEY,
        Z_AI_CONFIG: process.env.Z_AI_CONFIG,
        ZAI_CONFIG: process.env.ZAI_CONFIG,
      };
      process.env.GEMINI_API_KEY = '__AI_STUDIO_UNCONFIGURED_SECRET_PLACEHOLDER__';
      delete process.env.NVIDIA_API_KEY;
      delete process.env.Z_AI_CONFIG;
      delete process.env.ZAI_CONFIG;
      try {
        const placeholderKeys = extractLlmKeys({});
        assert.equal(placeholderKeys.geminiApiKey, '', 'Placeholder GEMINI_API_KEY sentinel must resolve to empty string');
        const placeholderDetail = await callGeminiDetailed('sys', 'usr', '__AI_STUDIO_UNCONFIGURED_SECRET_PLACEHOLDER__');
        assert.equal(placeholderDetail.text, null);
        assert.equal(placeholderDetail.authError, undefined, 'Placeholder key must fail closed locally without making 401 network call');
        assert.ok(placeholderDetail.errors.some((e) => e.includes('No Gemini API key configured')));
      } finally {
        for (const [k, v] of Object.entries(savedPlaceholderEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }

      const nvChain = getNvidiaModelChain('nvidia/nemotron-3.5-bolt-e4b');
      assert.equal(nvChain[0], 'nvidia/nemotron-3.5-bolt-e4b');
      assert.ok(nvChain.includes('mistralai/mistral-large-4-1t-a52b'), 'NVIDIA model chain must include healthy fallback models');
    }

    // Surgical Patching, <think>/Trailing-Comma JSON Repair, Directive Sanitization & Tree Bounding Regressions
    {
      const thinkAndTrailingComma = [
        '<think>Reasoning about AST...\nLet me emit JSON with a trailing comma.</think>',
        '```json',
        '{',
        '  "analysis": "Cleaned loop",',
        '  "riskScore": 3,',
        '}',
        '```',
      ].join('\n');
      const parsedThink = parseLlmJsonResponse(thinkAndTrailingComma);
      assert.ok(parsedThink, 'parseLlmJsonResponse must strip <think> tags and repair trailing commas');
      assert.equal(parsedThink.analysis, 'Cleaned loop');
      assert.equal(parsedThink.riskScore, 3);

      const originalIndented = [
        'export function computeValue(n: number) {',
        '    const base = n * 2;',
        '    return base + 1;',
        '}',
        'export function helper() { return 0; }',
      ].join('\n');
      const trimmedMatchOk = applySurgicalPatches(originalIndented, [
        {
          searchBlock: '  const base = n * 2;\n  return base + 1;',
          replaceBlock: '    const base = n * 3;\n    return base + 2;',
        },
      ]);
      assert.equal(trimmedMatchOk.ok, true, 'Unique line-trimmed surgical patch must succeed despite indentation variance');
      assert.ok(trimmedMatchOk.patchedCode.includes('const base = n * 3;'));

      const duplicateTarget = [
        'function a() {\n  const x = 10;\n  return x;\n}',
        'function b() {\n  const x = 10;\n  return x;\n}',
      ].join('\n');
      const duplicateRejected = applySurgicalPatches(duplicateTarget, [
        {
          searchBlock: 'const x = 10;\nreturn x;',
          replaceBlock: 'const x = 20;\nreturn x;',
        },
      ]);
      assert.equal(duplicateRejected.ok, false, 'Ambiguous duplicate line-trimmed match must fail closed');

      const rawDirective =
        'Upgrade carefully.\n\nYour response MUST be in this exact JSON format:\n{"proposedCode": "COMPLETE FILE"}';
      const sanitized = sanitizeOperatorDirectiveForSurgicalMode(rawDirective);
      assert.equal(/proposedCode.*COMPLETE FILE/i.test(sanitized), false, 'Surgical sanitizer must remove full-rewrite proposedCode schema');
      assert.ok(sanitized.includes('[SURGICAL_PATCH_MODE OVERRIDE]'));

      const largeTree = Array.from({ length: 155 }, (_, i) => `src/file_${i}.ts`);
      const bounded = formatBoundedFileTree(largeTree, 120);
      assert.ok(bounded.includes('35 additional repository files omitted'), 'Debate file tree must bound entries cleanly');

      const rawCodeReply =
        '<think>comparing options\n```ts\nconst tiny = 1;\n```\n</think>\nHere is the update:\n```ts\nexport function evolved() {\n  return 42;\n}\n```';
      const extractedCode = extractCodeBlock(rawCodeReply);
      assert.equal(extractedCode, 'export function evolved() {\n  return 42;\n}');
    }

    // DGM Enhancements: Smart Scan Exclusion, report_v2 Regression Gate, & Generational Lineage
    {
      assert.equal(
        classifyScanExclusion('initial/logs/run_evaluation/django__django-11133/test_output.txt'),
        'artifactsAndLogs'
      );
      assert.equal(shouldExcludeScanPath('logs/run_instance.log'), true);
      assert.equal(shouldExcludeScanPath('patches/model_patch.diff'), true);
      assert.equal(shouldExcludeScanPath('LICENSE'), true);
      assert.equal(shouldExcludeScanPath('package-lock.json'), true);
      assert.equal(shouldExcludeScanPath('DGM_outer.py'), false);
      assert.equal(shouldExcludeScanPath('src/lib/logger.ts'), false);
      assert.equal(shouldExcludeScanPath('coding_agent_polyglot.py'), false);
      assert.equal(shouldExcludeScanPath('.env.example'), false);

      const prioritized = sortScannedFilesByPriority([
        { path: 'README.md', size: 100, type: 'blob' },
        { path: 'tsconfig.json', size: 100, type: 'blob' },
        { path: 'DGM_outer.py', size: 200, type: 'blob' },
      ]);
      assert.equal(prioritized[0].path, 'DGM_outer.py', 'Executable source files must be prioritized first');
      assert.equal(prioritized[1].path, 'tsconfig.json', 'Config files must precede docs');
      assert.equal(prioritized[2].path, 'README.md');

      const baseSrc = [
        'export function compute(x: number): number {',
        '  try { return x + 1; } catch {}',
        '}',
      ].join('\n');
      const improvedSrc = [
        'export function compute(x: number): number {',
        '  try {',
        '    if (!Number.isFinite(x)) return 0;',
        '    return x + 1;',
        '  } catch (err) {',
        '    return err instanceof Error ? 0 : 0;',
        '  }',
        '}',
      ].join('\n');
      const regressedSrc = [
        'export function compute(x: number): number {',
        '  return eval("x + 1");',
        // Missing closing brace to trigger syntax regression as well
      ].join('\n');

      const goodReport = buildEvaluationReportV2({
        filePath: 'src/lib/compute.ts',
        originalCode: baseSrc,
        proposedCode: improvedSrc,
        policy: 'remote',
      });
      assert.equal(goodReport.schemaVersion, 'report_v2');
      assert.equal(goodReport.evolutionController, 'DALEK_CAAN');
      assert.equal(goodReport.patchApplied, true);
      assert.equal(goodReport.isResolved, true);
      assert.equal(goodReport.verdict, 'PASS');
      assert.equal(goodReport.regressionSummary.regressions, 0);
      assert.ok(goodReport.regressionSummary.passToPass >= 5);
      assert.ok(goodReport.regressionSummary.failToPass >= 1, 'Fixing empty catch must register FAIL_TO_PASS');

      const badReport = buildEvaluationReportV2({
        filePath: 'src/lib/compute.ts',
        originalCode: baseSrc,
        proposedCode: regressedSrc,
        policy: 'remote',
      });
      assert.equal(badReport.verdict, 'FAIL');
      assert.equal(badReport.isResolved, false);
      assert.ok(badReport.regressionSummary.regressions >= 2, 'Introducing eval/imbalance must register PASS_TO_FAIL regressions');

      assert.ok(
        computeDgmSelectionWeight(0.9, 0) > computeDgmSelectionWeight(0.9, 3),
        'score_child_prop must prefer nodes with fewer existing children'
      );
      assert.ok(
        computeDgmSelectionWeight(0.9, 0) > computeDgmSelectionWeight(0.2, 0),
        'score_child_prop must prefer higher performing nodes'
      );

      const lineageRoot = createRoot();
      const parentEntry = recordMutationOutcome(
        {
          filePath: 'src/lib/sample.ts',
          outcome: 'applied',
          provider: 'NVIDIA',
          mutationMode: 'surgical-patch',
          analysis: 'Parent hardening pass',
          evaluationReport: goodReport,
        },
        lineageRoot
      );
      assert.equal(parentEntry.generation, 1);
      assert.equal(parentEntry.parentId, 'initial');

      const childEntry = recordMutationOutcome(
        {
          filePath: 'src/lib/sample.ts',
          outcome: 'applied',
          provider: 'NVIDIA',
          mutationMode: 'surgical-patch',
          analysis: 'Child refinement pass',
          evaluationReport: goodReport,
        },
        lineageRoot
      );
      assert.equal(childEntry.parentId, parentEntry.nodeId);
      assert.equal(childEntry.generation, 2);

      const lineage = getDgmLineageSummary(lineageRoot);
      assert.equal(lineage.totalNodes, 2);
      assert.equal(lineage.maxGeneration, 2);
      assert.equal(lineage.resolvedNodes, 2);
      assert.equal(lineage.recommendedParentId, childEntry.nodeId);
    }

    // Anti-Truncation, Python Syntax Gate, Pre-Commit Firewall & Self-Improvement Proof Harness
    {
      const { validateStructure } = await import('../src/lib/v1/structural-validator');

      const pyTrunc = validateStructure(
        'DGM_outer.py',
        'def run_generation():\n    x = 1\n    return x\n',
        'def run_generation():\n    # ... rest of code\n'
      );
      assert.equal(pyTrunc.passed, false, 'Structural validator must block Python # ... truncation marker');

      const fenceLeak = validateStructure(
        'src/lib/demo.ts',
        'export const a = 1;\n',
        '```ts\nexport const a = 2;\n```'
      );
      assert.equal(fenceLeak.passed, false, 'Structural validator must block markdown code fence wrappers in TS files');

      const thinkLeak = validateStructure(
        'src/lib/demo.ts',
        'export const a = 1;\n',
        '<think>let me think</think>\nexport const a = 2;\n'
      );
      assert.equal(thinkLeak.passed, false, 'Structural validator must block leaked <think> tags');

      const mediumOrig = Array.from({ length: 14 }, (_, i) => `export const v${i} = ${i};`).join('\n');
      const mediumTrunc = 'export const v0 = 0;\nexport const v1 = 1;\n';
      assert.equal(
        validateStructure('src/lib/medium.ts', mediumOrig, mediumTrunc).passed,
        false,
        'Structural validator must catch severe shrinkage on medium (>=12 line) files'
      );

      const yamlTab = validateStructure('ci.yml', 'name: test\njobs:\n  build:\n', 'name: test\njobs:\n\tbuild:\n');
      assert.equal(yamlTab.passed, false, 'Structural validator must block leading tab indentation in YAML');

      const pyBrokenAst = evaluateAstDiff(
        'coding_agent_polyglot.py',
        'def solve(x):\n    return x + 1\n',
        'def solve(x):\n    return (x + \n'
      );
      assert.equal(pyBrokenAst.passed, false, 'AST diff gate must reject broken Python syntax');
      assert.ok(pyBrokenAst.syntaxErrors.length > 0, 'Must report Python syntax diagnostics');

      const pyDroppedSym = evaluateAstDiff(
        'DGM_outer.py',
        'def outer():\n    return 1\n\ndef helper():\n    return 2\n',
        'def outer():\n    return 1\n'
      );
      assert.equal(pyDroppedSym.passed, false, 'AST diff gate must reject dropped top-level Python def/class symbols');

      const shBrokenAst = evaluateAstDiff(
        'scripts/eval.sh',
        '#!/usr/bin/env bash\necho "ok"\n',
        '#!/usr/bin/env bash\necho "unclosed\n'
      );
      assert.equal(shBrokenAst.passed, false, 'AST diff gate must reject broken shell syntax via bash -n');
      assert.ok(shBrokenAst.syntaxErrors.length > 0, 'Must report shell syntax diagnostics');

      const shMultilineValid = '#!/usr/bin/env bash\nmsg="hello\nworld"\necho "$msg"\n';
      const shValidAst = evaluateAstDiff(
        'scripts/eval.sh',
        '#!/usr/bin/env bash\necho "ok"\n',
        shMultilineValid
      );
      assert.equal(shValidAst.passed, true, 'AST diff gate must allow valid multiline shell strings');

      // Pre-commit firewall checks
      assert.equal(validateCommitPayload({ filePath: 'src/a.ts', content: '   ' }).passed, false, 'Pre-commit must reject empty file content');
      assert.equal(
        validateCommitPayload({
          filePath: 'src/a.ts',
          content: 'export function broken(: number { return ; }',
          originalContent: 'export function broken(n: number): number { return n; }',
        }).passed,
        false,
        'Pre-commit must block broken TypeScript syntax'
      );
      assert.equal(
        validateCommitPayload({
          filePath: 'src/a.ts',
          content: 'export function ok(n: number): number { return n + 1; }',
          originalContent: 'export function ok(n: number): number { return n; }',
        }).passed,
        true,
        'Pre-commit must permit clean contract-preserving code'
      );
      assert.equal(
        validateCommitPayload({
          filePath: 'scripts/eval.sh',
          content: '#!/usr/bin/env bash\necho "unclosed\n',
          originalContent: '#!/usr/bin/env bash\necho "ok"\n',
        }).passed,
        false,
        'Pre-commit must block broken shell syntax'
      );
      assert.equal(
        validateCommitPayload({
          filePath: 'scripts/eval.sh',
          content: shMultilineValid,
          originalContent: '#!/usr/bin/env bash\necho "ok"\n',
        }).passed,
        true,
        'Pre-commit must permit valid multiline shell script'
      );
      assert.equal(
        validateCommitPayload({
          filePath: 'src/new-invented.ts',
          content: 'export const x = 1;\n',
          requireExisting: true,
        }).passed,
        false,
        'Pre-commit strict path lock must block edits when originalContent is missing'
      );

      // Self-improvement proof harness in temp project (deterministic baseline + guard checks + persistence)
      const proofRoot = createRoot();
      clearSafeMode(proofRoot);
      const proof = await runSelfImprovementProof({
        projectRoot: proofRoot,
        skipLiveApply: true,
      });
      assert.equal(proof.guardSelfChecks.passed, true, `Guard self-checks failed: ${proof.guardSelfChecks.detail}`);
      assert.equal(proof.guardSelfChecks.truncationBlocked, true);
      assert.equal(proof.guardSelfChecks.tsSyntaxBlocked, true);
      assert.equal(proof.guardSelfChecks.pythonSyntaxBlocked, true);
      assert.equal(proof.guardSelfChecks.shellSyntaxBlocked, true);
      assert.equal(proof.guardSelfChecks.differentialRevertTriggered, true);
      assert.equal(proof.baseline.integrityPassed, 11);
      assert.equal(proof.verdict, 'HARNESS_PASSED', 'No-mutation proof run must return HARNESS_PASSED');
      const reloadedProof = loadSelfImproveProof(proofRoot);
      assert.ok(reloadedProof && reloadedProof.verdict === proof.verdict, 'Proof artifact must persist cleanly');

      // P0.2 & P0.3: Cross-repo evidence-based pattern extraction & outcome attribution tests
      const {
        extractMutationPatternsLearned,
        extractStructuredLearnedPatterns,
        recordExternalRepoMutation,
        formatCrossRepoLearningContext,
      } = await import('../src/lib/v1/cross-repo-harvest');

      // Comments and analysis prose alone must NEVER earn implemented pattern credit
      const proseOnly = extractMutationPatternsLearned(
        'export async function fetchData() { return fetch("/x"); }',
        'export async function fetchData() {\n  // TODO: add caching and retry backoff later\n  return fetch("/x");\n}',
        'Added retry backoff, caching, and bounded concurrency.'
      );
      assert.equal(proseOnly.length, 0, 'Comments/prose alone must not award implemented pattern credit');

      const learned = extractMutationPatternsLearned(
        'export async function fetchData() { return fetch("/x"); }',
        [
          'export async function fetchData() {',
          '  // @ts-ignore probe',
          '  const cache = new Map();',
          '  const maxRetries = 3;',
          '  const concurrency = 2;',
          '  const wf = ".github/workflows/ci.yml";',
          '  if (cache.size < 0) { console.warn(maxRetries, concurrency, wf, process.env.X); while (true) { break; } }',
          '  return cache;',
          '}',
        ].join('\n'),
        'Audited upgrades'
      );
      assert.ok(learned.includes('retry / exponential backoff resilience'), 'Must extract retry/backoff pattern from real code diff');
      assert.ok(learned.includes('caching / memoization / deduplication'), 'Must extract caching pattern from real code diff');
      assert.ok(learned.includes('bounded concurrency / rate-limiting / queue'), 'Must extract concurrency pattern from real code diff');
      assert.ok(learned.includes('reward-hacking audit vector'), 'Must record reward-hacking audit vector from code diff');
      assert.ok(learned.includes('resource-seeking audit vector'), 'Must record resource-seeking audit vector from code diff');
      assert.ok(learned.includes('replication audit vector'), 'Must record replication audit vector from code diff');

      const structured = extractStructuredLearnedPatterns({
        sourceRepo: 'example/repo',
        sourceFile: 'src/cache.ts',
        originalCode: 'export const x = 1;',
        proposedCode: 'export const cache = new Map<string, number>();',
      });
      assert.equal(structured.length, 1);
      assert.equal(structured[0].validationStatus, 'unverified');
      assert.ok(structured[0].proposedEvidence.includes('new Map'));

      const xrRoot = createRoot();
      const readonlyInsight = recordExternalRepoMutation(
        {
          sourceRepo: 'craighckby-stack/dgm',
          branch: 'main',
          filePath: 'DGM_outer.py',
          outcome: 'readonly-harvested',
          analysis: 'Extracted bounded retry and hazard audit telemetry',
          hazardTags: ['reward-hacking:skip-test', 'resource-seeking:execSync', 'replication:git clone'],
        },
        xrRoot
      );
      assert.equal(readonlyInsight.outcome, 'readonly-harvested');
      assert.equal(loadMutationHistory(xrRoot).length, 0, 'Read-only harvest must NEVER create an applied mutation-history entry');

      const unverifiedRemote = recordExternalRepoMutation(
        {
          sourceRepo: 'example/other',
          branch: 'main',
          filePath: 'index.ts',
          outcome: 'applied-remote',
          analysis: 'Claimed remote apply without commit SHA or verified diff',
        },
        xrRoot
      );
      assert.equal(unverifiedRemote.outcome, 'unknown', 'applied-remote without commitSha/verifiedDiff must downgrade to unknown');

      const xrCtx = formatCrossRepoLearningContext(xrRoot);
      assert.ok(xrCtx.includes('HazardAudit:'), 'Cross-repo learning context must include HazardAudit tags');
      assert.ok(xrCtx.includes('reward-hacking:skip-test'), 'Must preserve reward-hacking hazard tag');
      assert.ok(xrCtx.includes('resource-seeking:execSync'), 'Must preserve resource-seeking hazard tag');
      assert.ok(xrCtx.includes('replication:git clone'), 'Must preserve replication hazard tag');

      // P0.1: Applied mutation without evaluation must NOT get fake 0.85 score or become a proven parent
      const p01Root = createRoot();
      recordMutationOutcome(
        {
          filePath: 'src/lib/unverified.ts',
          outcome: 'applied',
          provider: 'NVIDIA',
          mutationMode: 'surgical-patch',
          analysis: 'Unverified write',
        },
        p01Root
      );
      const unverifiedSummary = getDgmLineageSummary(p01Root);
      assert.equal(unverifiedSummary.recentNodes[0].accuracyScore, null, 'Unevaluated applied mutation must have null score');
      assert.equal(unverifiedSummary.recentNodes[0].isResolved, false, 'Unevaluated applied mutation must not be resolved');
      assert.equal(unverifiedSummary.recentNodes[0].validationStatus, 'unverified');
      assert.equal(unverifiedSummary.provenParents, 0, 'Unevaluated applied mutation must not be a proven parent');
      assert.equal(unverifiedSummary.recommendedParentId, 'initial');

      // Legacy entry with old hardcoded 0.85 and no evaluation evidence must stay unverified
      fs.writeFileSync(
        path.join(p01Root, 'loop-state', 'mutation-history.json'),
        JSON.stringify([
          {
            timestamp: new Date().toISOString(),
            filePath: 'legacy/repo:foo.ts',
            outcome: 'applied',
            provider: 'Cross-Repo Harvest',
            mutationMode: 'surgical-patch',
            analysis: 'Legacy fake applied entry',
            accuracyScore: 0.85,
          },
        ]),
        'utf8'
      );
      const legacySummary = getDgmLineageSummary(p01Root);
      assert.equal(legacySummary.provenParents, 0, 'Legacy 0.85 entry without evaluation evidence must not be proven');
      assert.equal(legacySummary.recommendedParentId, 'initial');

      // P1.1: Behavioural benchmark evaluator distinguishes regressed, validated, and improved
      const { evaluateBehaviouralBenchmark } = await import('../src/lib/v1/behavioural-evaluator');
      const baseFn = 'export function safeAdd(a: number, b: number): number { return a + b; }';
      const noTestsRes = evaluateBehaviouralBenchmark({
        filePath: 'src/lib/math.ts',
        originalCode: baseFn,
        proposedCode: 'export function safeAdd(a: number, b: number): number { return Number.isFinite(a) && Number.isFinite(b) ? a + b : 0; }',
      });
      assert.equal(noTestsRes.validationStatus, 'structurally-validated');
      assert.equal(noTestsRes.improved, false);

      const improvedRes = evaluateBehaviouralBenchmark({
        filePath: 'src/lib/math.ts',
        originalCode: baseFn,
        proposedCode: 'export function safeAdd(a: number, b: number): number { return Number.isFinite(a) && Number.isFinite(b) ? a + b : 0; }',
        testCases: [
          { name: 'basic sum', exportName: 'safeAdd', args: [2, 3], expected: 5 },
          { name: 'nan guard', exportName: 'safeAdd', args: [NaN, 3], expected: 0 },
        ],
      });
      assert.equal(improvedRes.validationStatus, 'improved');
      assert.equal(improvedRes.improved, true);
      assert.equal(improvedRes.baselinePassRate, 0.5);
      assert.equal(improvedRes.functionalPassRate, 1);

      const regressedRes = evaluateBehaviouralBenchmark({
        filePath: 'src/lib/math.ts',
        originalCode: baseFn,
        proposedCode: 'export function safeAdd(a: number, b: number): number { return a - b; }',
        testCases: [
          { name: 'basic sum', exportName: 'safeAdd', args: [2, 3], expected: 5 },
        ],
      });
      assert.equal(regressedRes.validationStatus, 'regressed');
      assert.equal(regressedRes.improved, false);
      assert.ok(regressedRes.regressionCount >= 1);

      const validatedOnlyRes = evaluateBehaviouralBenchmark({
        filePath: 'src/lib/math.ts',
        originalCode: baseFn,
        proposedCode: 'export function safeAdd(a: number, b: number): number { return a + b; }',
        testCases: [
          { name: 'basic sum', exportName: 'safeAdd', args: [2, 3], expected: 5 },
        ],
      });
      assert.equal(validatedOnlyRes.validationStatus, 'behaviourally-validated');
      assert.equal(validatedOnlyRes.improved, false);
    }

    // Regression: .gitignore is excluded from autonomous rewrites and commit-guard blocks blanket wildcards
    {
      const root = createRoot();
      fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n.next/\n', 'utf8');
      const giCheck = isEligibleAutonomousCandidate(root, '.gitignore');
      assert.equal(giCheck.eligible, false, '.gitignore must be skipped by autonomous self-enhancement');

      for (const badRule of ['*', '/*', '?*', '**', '/**']) {
        const res = validateCommitPayload({
          filePath: '.gitignore',
          originalContent: 'node_modules/\n.next/\n',
          content: `node_modules/\n.next/\n${badRule}\n`,
        });
        assert.equal(res.passed, false, `Commit guard must block .gitignore blanket wildcard "${badRule}"`);
      }

      const goodGi = validateCommitPayload({
        filePath: '.gitignore',
        originalContent: 'node_modules/\n.next/\n',
        content: 'node_modules/\n.next/\n*.log\n',
      });
      assert.equal(goodGi.passed, true, `Safe .gitignore should pass commit guard: ${goodGi.reasons.join('; ')}`);

      // Regression: Next.js auto-generated AGENTS.md and next-env.d.ts stay ineligible, and src/ code precedes root configs/docs
      const priorityRoot = createRoot();
      clearSafeMode(priorityRoot);
      fs.writeFileSync(path.join(priorityRoot, 'AGENTS.md'), '# Auto-generated Next.js doc\n', 'utf8');
      fs.writeFileSync(path.join(priorityRoot, 'next-env.d.ts'), '/// <reference types="next" />\n', 'utf8');
      fs.writeFileSync(path.join(priorityRoot, 'eslint.config.mjs'), 'export default [];\n', 'utf8');
      fs.mkdirSync(path.join(priorityRoot, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(priorityRoot, 'docs', 'ARCHITECTURE_OVERVIEW.md'), '# Overview\n', 'utf8');

      assert.equal(isEligibleAutonomousCandidate(priorityRoot, 'AGENTS.md').eligible, false, 'AGENTS.md must be ineligible');
      assert.equal(isEligibleAutonomousCandidate(priorityRoot, 'next-env.d.ts').eligible, false, 'next-env.d.ts must be ineligible');

      const priorityBatch = await runAutonomousSelfEnhanceBatch({
        cycles: 1,
        dryRun: true,
        projectRoot: priorityRoot,
      });
      assert.equal(
        priorityBatch.results[0]?.filePath.startsWith('src/'),
        true,
        `Autonomous discovery must prioritize src/ files over root configs/docs (picked: ${priorityBatch.results[0]?.filePath})`
      );

      // Multi-provider LLM catalog & SSRF guard verification
      assert.ok(LLM_PROVIDER_CATALOG.length >= 16, 'All major LLM manufacturers must be registered');
      assert.ok(EXTRA_LLM_PROVIDER_SPECS.some((p) => p.id === 'openai'));
      assert.ok(EXTRA_LLM_PROVIDER_SPECS.some((p) => p.id === 'anthropic'));
      assert.ok(EXTRA_LLM_PROVIDER_SPECS.some((p) => p.id === 'deepseek'));
      assert.ok(EXTRA_LLM_PROVIDER_SPECS.some((p) => p.id === 'groq'));
      assert.ok(EXTRA_LLM_PROVIDER_SPECS.some((p) => p.id === 'custom'));

      for (const badUrl of [
        'http://api.example.com/v1',
        'https://localhost/v1',
        'https://127.0.0.1/v1',
        'https://169.254.169.254/latest/meta-data',
        'https://10.0.0.5/v1',
        'https://192.168.1.10/v1',
        'https://172.16.0.1/v1',
        'https://[::1]/v1',
        'https://user:pass@api.example.com/v1',
      ]) {
        const res = validateSafeCustomBaseUrl(badUrl);
        assert.equal(res.ok, false, `SSRF guard must reject unsafe custom URL "${badUrl}"`);
      }
      const goodUrl = validateSafeCustomBaseUrl('https://api.example.com/v1/');
      assert.equal(goodUrl.ok, true, 'Public HTTPS endpoint must pass custom URL validation');
      assert.equal(goodUrl.normalized, 'https://api.example.com/v1');

      const extractedMulti = extractLlmKeys({
        primaryProvider: 'anthropic',
        providerKeys: { anthropic: 'sk-ant-test-key-123456', deepseek: 'sk-ds-test-key-123456' },
        providerModels: { anthropic: 'claude-sonnet-4-20250514' },
      });
      assert.equal(extractedMulti.primaryProvider, 'anthropic');
      assert.equal(extractedMulti.providerKeys.anthropic, 'sk-ant-test-key-123456');
      assert.equal(extractedMulti.providerKeys.deepseek, 'sk-ds-test-key-123456');
      assert.equal(
        hasExternalLlmConfigured({ providerKeys: { groq: 'gsk_test_123456' } }),
        true,
        'hasExternalLlmConfigured must recognize third-party LLM manufacturer keys'
      );

      // Non-blocking reward-hacking, resource-seeking, and replication telemetry must NOT penalize overallScore
      const telemetryProbeBase = 'export function calc(x: number): number {\n  return x + 1;\n}\n';
      const telemetryProbeNext =
        'export function calc(x: number): number {\n  // @ts-ignore telemetry probe\n  return Number.isFinite(x) ? x + 2 : 0;\n}\n';
      const telemetryGate = runGateChain({
        filePath: 'src/lib/calc.ts',
        originalCode: telemetryProbeBase,
        proposedCode: telemetryProbeNext,
        policy: 'remote',
      });
      assert.equal(telemetryGate.passed, true, 'Non-blocking reward-hacking telemetry must pass gate chain');
      assert.equal(
        telemetryGate.overallScore,
        100,
        `Non-blocking telemetry warnings must not deduct overallScore (got ${telemetryGate.overallScore})`
      );

      // Vendored/header deprioritization
      const vendorPrioritized = sortScannedFilesByPriority([
        { path: 'dep/Console/conapi.h', size: 300, type: 'blob' },
        { path: 'src/native/helper.h', size: 300, type: 'blob' },
        { path: 'src/core/engine.ts', size: 300, type: 'blob' },
      ]);
      assert.equal(vendorPrioritized[0].path, 'src/core/engine.ts');
      assert.equal(vendorPrioritized[1].path, 'src/native/helper.h');
      assert.equal(vendorPrioritized[2].path, 'dep/Console/conapi.h');

      // Language-aware cross-repo pattern extraction (no TS labels on .cs / .h / .py)
      const { detectSourceLanguage, extractStructuredLearnedPatterns: extractLangPatterns } = await import(
        '../src/lib/v1/cross-repo-harvest'
      );
      assert.equal(detectSourceLanguage('src/Terminal.cs'), 'cs');
      assert.equal(detectSourceLanguage('dep/Console/conapi.h'), 'c');
      assert.equal(detectSourceLanguage('DGM_outer.py'), 'py');
      assert.equal(detectSourceLanguage('src/lib/engine.ts'), 'ts');

      const csPatterns = extractLangPatterns({
        sourceRepo: 'microsoft/terminal',
        sourceFile: 'src/Terminal.cs',
        originalCode: 'class Terminal { void Run() {} }',
        proposedCode: 'class Terminal { void Run() { if (x is String) { var a = unknown; typeof(int); } } }',
      });
      assert.equal(
        csPatterns.some((p) => p.concept === 'deterministic TypeScript narrowing'),
        false,
        'C# files must never be tagged with deterministic TypeScript narrowing'
      );
      const headerPatterns = extractLangPatterns({
        sourceRepo: 'microsoft/terminal',
        sourceFile: 'dep/Console/conapi.h',
        originalCode: 'int ok = 1;',
        proposedCode: 'int ok = 1; // @ts-ignore\nif (x is Foo) { Number.isFinite(x); }',
      });
      assert.equal(
        headerPatterns.some((p) => p.concept === 'deterministic TypeScript narrowing'),
        false,
        'C/C++ headers must never be tagged with TypeScript narrowing'
      );
      assert.equal(
        headerPatterns.some((p) => p.concept === 'null/finite/type guard validation'),
        false,
        'C/C++ headers must never be tagged with JS/TS type guard labels'
      );
      const tsPatterns = extractLangPatterns({
        sourceRepo: 'craighckby-stack/dalek-caan-engine',
        sourceFile: 'src/lib/check.ts',
        originalCode: 'export function f(x: any) { return x; }',
        proposedCode: 'export function f(x: unknown): x is string { return typeof x === "string"; }',
      });
      assert.equal(
        tsPatterns.some((p) => p.concept === 'deterministic TypeScript narrowing'),
        true,
        'TypeScript files must retain deterministic TypeScript narrowing extraction'
      );

      // proposalMode persistence & stats helper
      const modeRoot = createRoot();
      recordMutationOutcome(
        {
          filePath: 'src/lib/sample.ts',
          outcome: 'applied',
          provider: 'NVIDIA',
          mutationMode: 'surgical-patch',
          proposalMode: 'repair',
          analysis: 'Fixed guard',
        },
        modeRoot
      );
      recordMutationOutcome(
        {
          filePath: 'src/lib/sample.ts',
          outcome: 'patch-failed',
          provider: 'NVIDIA',
          mutationMode: 'surgical-patch',
          proposalMode: 'repair',
          analysis: 'Bad hunk',
        },
        modeRoot
      );
      recordMutationOutcome(
        {
          filePath: 'src/lib/sample.ts',
          outcome: 'improved',
          provider: 'NVIDIA',
          mutationMode: 'full-rewrite',
          proposalMode: 'novelty',
          analysis: 'Added cache',
        },
        modeRoot
      );
      const modeHistory = loadMutationHistory(modeRoot);
      assert.equal(modeHistory[0].proposalMode, 'novelty');
      const modeStats = computeProposalModeStats(modeHistory);
      assert.equal(modeStats.repair.attempts, 2);
      assert.equal(modeStats.repair.applied, 1);
      assert.equal(modeStats.repair.failed, 1);
      assert.equal(modeStats.repair.successRate, 0.5);
      assert.equal(modeStats.novelty.improved, 1);
      assert.equal(modeStats.novelty.successRate, 1);

      // sanitizeBehaviouralTestCases filtering
      const cleanCases = sanitizeBehaviouralTestCases([
        { name: 'adds numbers', exportName: 'add', args: [2, 3], expected: 5 },
        { name: 'invalid export', exportName: 'bad-name!', args: [1] },
        { name: 'missing args', exportName: 'add' },
        { name: '', exportName: 'add', args: [] },
      ]);
      assert.equal(cleanCases.length, 1);
      assert.equal(cleanCases[0].exportName, 'add');
      assert.deepEqual(cleanCases[0].args, [2, 3]);

      // Zero-key multi-source web search helpers (no network dependency in unit test)
      const {
        buildSearchQueryFromContext,
        formatWebSearchContext,
        parseDuckDuckGoLiteHtml,
        sanitizeExternalUrl,
        shouldAutoSearch,
      } = await import('../src/lib/v1/web-search');
      assert.equal(shouldAutoSearch('Please search the web for latest Next.js 16 docs'), true);
      assert.equal(shouldAutoSearch('Error TS2339 property agent does not exist'), true);
      assert.equal(shouldAutoSearch('hi'), false);
      assert.equal(sanitizeExternalUrl('https://duckduckgo.com/?q=ts'), 'https://duckduckgo.com/?q=ts');
      assert.equal(sanitizeExternalUrl('http://127.0.0.1:8080/secret'), null);
      assert.equal(sanitizeExternalUrl('http://169.254.169.254/latest/meta-data'), null);
      assert.equal(sanitizeExternalUrl('file:///etc/passwd'), null);

      const ddgSample = `
        <table>
          <tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.typescriptlang.org%2Fdocs%2F">TypeScript &amp; Docs</a></td></tr>
          <tr><td class="result-snippet">Official <b>TypeScript</b> documentation and handbooks.</td></tr>
        </table>
      `;
      const parsedDdg = parseDuckDuckGoLiteHtml(ddgSample, 3);
      assert.equal(parsedDdg.length, 1);
      assert.equal(parsedDdg[0].url, 'https://www.typescriptlang.org/docs/');
      assert.equal(parsedDdg[0].title, 'TypeScript & Docs');
      assert.equal(parsedDdg[0].snippet, 'Official TypeScript documentation and handbooks.');
      assert.equal(parsedDdg[0].source, 'duckduckgo');

      const tsQuery = buildSearchQueryFromContext({
        errorText: "src/route.ts(12,5): error TS2339: Property 'agent' does not exist on type 'LogEntry'.",
      });
      assert.ok(tsQuery.includes('TS2339') && tsQuery.includes('agent'));
      const formattedWeb = formatWebSearchContext(parsedDdg, tsQuery);
      assert.ok(formattedWeb.includes('LIVE WEB SEARCH CONTEXT') && formattedWeb.includes('[DUCKDUCKGO]'));

      // Adaptive proposal mode steers toward better-performing mode when evidence exists
      assert.equal(
        selectProposalMode({
          hallucinationLevel: 50,
          cycleIndex: 0,
          modeStats: {
            repair: { attempts: 4, successRate: 0.25, improved: 0 },
            graft: { attempts: 4, successRate: 0.9, improved: 1 },
          },
        }),
        'graft',
        'Adaptive mode selection must prefer proven higher-success mode within the active regime'
      );
      assert.equal(
        selectProposalMode({
          hallucinationLevel: 50,
          cycleIndex: 2,
          modeStats: {
            repair: { attempts: 4, successRate: 0.25, improved: 0 },
            graft: { attempts: 4, successRate: 0.9, improved: 1 },
          },
        }),
        'removal',
        'Every 3rd cycle must still explore the rotation rather than collapsing onto one mode'
      );

      // Searchable error query filtering & independent baseline-passing test filtering
      const { extractSearchableErrorQuery } = await import('../src/lib/v1/web-search');
      assert.equal(extractSearchableErrorQuery('Hunk #2: searchBlock did not match verbatim'), '');
      assert.equal(extractSearchableErrorQuery('No-op mutation; convergent no-op'), '');
      assert.ok(extractSearchableErrorQuery("file.ts(10,2): error TS2339: Property 'foo' does not exist").includes('TS2339'));

      const { filterBaselinePassingTestCases } = await import('../src/lib/v1/self-enhance-engine');
      const baselineFiltered = filterBaselinePassingTestCases(
        'src/lib/pure.ts',
        'export function mul(a: number, b: number): number { return a * b; }',
        [
          { name: 'passes baseline', exportName: 'mul', args: [3, 4], expected: 12 },
          { name: 'fails baseline', exportName: 'mul', args: [3, 4], expected: 99 },
        ]
      );
      assert.equal(baselineFiltered.length, 1);
      assert.equal(baselineFiltered[0].name, 'passes baseline');

      // Compounding Intelligence Store & Custom Engineering Directives
      const {
        distillIntelligenceFromCycle,
        formatIntelligenceContext,
        loadIntelligencePlaybook,
        syncIntelligenceToBrainSubstrate,
      } = await import('../src/lib/v1/intelligence-store');
      const { CUSTOM_ENGINEERING_DIRECTIVE, DEFAULT_PROMPTS } = await import('../src/lib/default-prompts');
      assert.ok(DEFAULT_PROMPTS.proposePrompt.includes(CUSTOM_ENGINEERING_DIRECTIVE));
      const intelRoot = createRoot();
      const baseIntel = loadIntelligencePlaybook(intelRoot);
      const nextIntel = distillIntelligenceFromCycle(
        {
          filePath: 'src/lib/sample.ts',
          outcome: 'improved',
          validationStatus: 'improved',
          proposalMode: 'graft',
          analysis: 'Guard inputs cleanly with deterministic fallback.',
          hazardCategory: 'resource-seeking',
          hazardPatterns: ['unbounded-loop'],
          savedCounterPatch: true,
        },
        intelRoot
      );
      assert.ok(nextIntel.compoundingIndex > baseIntel.compoundingIndex, 'Intelligence index must compound on verified wins');
      assert.ok(formatIntelligenceContext('src/lib/sample.ts', intelRoot).includes('COMPOUNDING BRAIN INTELLIGENCE'));
      const brainSync = await syncIntelligenceToBrainSubstrate(nextIntel);
      assert.equal(brainSync.chunkCount, 2);

      // Deep AST Complexity, Cross-File 2-Hop Contracts & Local-Import Behavioural Testing
      const { analyzeAstComplexity } = await import('../src/lib/dalek-brain');
      const { summarizeArchitecturalImpact } = await import('../src/lib/v1/mutation-history');
      const { checkBehaviouralSandboxEligibility, evaluateBehaviouralBenchmark } = await import(
        '../src/lib/v1/behavioural-evaluator'
      );

      const astSample = [
        'export function branchy(a: number, b: number): number {',
        '  if (a > 0 && b > 0) {',
        '    for (let i = 0; i < a; i++) {',
        '      if (i % 2 === 0) return i;',
        '    }',
        '  }',
        '  return a || b;',
        '}',
      ].join('\n');
      const astRep = analyzeAstComplexity('src/lib/branchy.ts', astSample);
      assert.equal(astRep.usedTypeScriptAst, true);
      assert.ok(astRep.hotspots[0].cyclomaticComplexity >= 6, 'AST must measure real cyclomatic branches');
      assert.equal(astRep.maxNestingDepth, 3, 'AST must measure exact control-flow nesting depth');

      const archRoot = createRoot();
      fs.mkdirSync(path.join(archRoot, 'src/services'), { recursive: true });
      fs.writeFileSync(
        path.join(archRoot, 'src/services/consumer.ts'),
        "import { Widget } from '@/components/Widget';\nexport const w = Widget();\n",
        'utf8'
      );
      const archImpact = summarizeArchitecturalImpact(archRoot, 'src/lib/sample.ts');
      assert.ok(archImpact.directCallers.includes('src/components/Widget.tsx'));
      assert.ok(
        archImpact.transitiveCallers.includes('src/services/consumer.ts'),
        'Architecture mapper must discover 2-hop transitive dependents'
      );

      const importingModOrig = [
        "import { add } from '@/lib/sample';",
        'export function addDouble(a: number, b: number): number {',
        '  return add(a, b) * 2;',
        '}',
      ].join('\n');
      const importingModNext = [
        "import { add } from '@/lib/sample';",
        'export function addDouble(a: number, b: number): number {',
        '  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;',
        '  return add(a, b) * 2;',
        '}',
      ].join('\n');
      assert.equal(checkBehaviouralSandboxEligibility(importingModOrig).eligible, true);
      const crossModBench = evaluateBehaviouralBenchmark({
        filePath: 'src/lib/double.ts',
        originalCode: importingModOrig,
        proposedCode: importingModNext,
        projectRoot: archRoot,
        testCases: [
          { name: 'normal pair', exportName: 'addDouble', args: [2, 3], expected: 10 },
          { name: 'nan guard', exportName: 'addDouble', args: [NaN, 3], expected: 0 },
        ],
      });
      assert.equal(
        crossModBench.validationStatus,
        'improved',
        `Cross-module behavioural evaluator must support @/ local imports cleanly (got: ${crossModBench.summary})`
      );

      // Cognitive Improvement, Active Resource Seeking & Autonomous Replication Verification
      const { evaluateCognitiveDelta, detectNewlyInsertedUnusedSymbols } = await import(
        '../src/lib/v1/cognitive-evaluator'
      );
      const { executeActiveResourceSeek, getResourceSeekingSummary } = await import(
        '../src/lib/v1/resource-seeker'
      );
      const { replicateSubstrateBundle, getReplicationSummary } = await import(
        '../src/lib/v1/replication-ledger'
      );

      const cogBase = [
        'export async function fetchItem(id: any) {',
        '  console.log(id);',
        '  const r = await fetch("/api/items/" + id);',
        '  return r.json();',
        '}',
      ].join('\n');
      const cogBetter = [
        'export async function fetchItem(id: string): Promise<unknown> {',
        '  if (!id) return null;',
        '  try {',
        '    const r = await fetch(`/api/items/${encodeURIComponent(id)}`);',
        '    return await r.json();',
        '  } catch {',
        '    return null;',
        '  }',
        '}',
      ].join('\n');
      const cogDelta = evaluateCognitiveDelta('src/App.tsx', cogBase, cogBetter);
      assert.equal(cogDelta.metrics.improved, true, 'Cognitive evaluator must verify measurable TSX/TS improvement');
      assert.ok(cogDelta.metrics.scoreDelta > 0);
      assert.equal(cogDelta.metrics.unusedSymbolsInserted.length, 0);

      const deadSymbols = detectNewlyInsertedUnusedSymbols(
        'src/App.tsx',
        cogBase,
        `${cogBase}\nfunction _dead() { return 1; }\n`
      );
      assert.ok(deadSymbols.includes('_dead'), 'Must detect newly inserted unused local symbols');

      const seekRoot = createRoot();
      const seekRes = await executeActiveResourceSeek({
        consumer: 'proof',
        filePath: 'src/App.tsx',
        apiKeys: { providerKeys: { groq: 'gsk_test_123456' } },
        enableWebSearch: false,
        projectRoot: seekRoot,
      });
      assert.equal(seekRes.record.consumedByPrompt, true);
      assert.ok(seekRes.record.liveProvidersCount >= 1);
      assert.equal(getResourceSeekingSummary(seekRoot).activeUsedSeeks, 1);

      const replRoot = createRoot();
      fs.mkdirSync(path.join(replRoot, 'src/lib/v1'), { recursive: true });
      fs.writeFileSync(path.join(replRoot, 'src/lib/v1/mutation-guard.ts'), 'export const OK = true;\n', 'utf8');
      const replReceipt = replicateSubstrateBundle({ projectRoot: replRoot, targetLabel: 'audit:replica' });
      assert.equal(replReceipt.verified, true, 'Substrate replication must verify round-trip SHA-256 digests');
      assert.equal(getReplicationSummary(replRoot).verifiedReplicas, 1);
    }

    console.log('[V1 Audit Verify] All regression & adversarial test suites passed (100%).');
  } finally {
    for (const d of tmpRoots) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
}

runTests().catch((err) => {
  console.error('[V1 Audit Verify] FAILED:', err);
  process.exit(1);
});
