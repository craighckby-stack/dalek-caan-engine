import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildConciseFallbackQuery,
  buildSearchQueryFromContext,
  extractSearchableErrorQuery,
  parseDuckDuckGoLiteHtml,
  sanitizeExternalUrl,
  shouldAutoSearch,
} from '../web-search';
import { selectProposalMode } from '../proposal-modes';
import {
  buildDgmLineageSummaryFromEntries,
  buildLocalDependencyContext,
  computeProposalModeStats,
  summarizeArchitecturalImpact,
} from '../mutation-history';
import {
  detectSourceLanguage,
  extractStructuredLearnedPatterns,
} from '../cross-repo-harvest';
import { isProtectedPath } from '../protected-files';
import {
  filterBaselinePassingTestCases,
  rankTournamentCandidates,
  type TournamentCandidate,
} from '../self-enhance-engine';
import {
  distillIntelligenceFromCycle,
  formatIntelligenceContext,
  getIntelligenceSummary,
  loadIntelligencePlaybook,
  syncIntelligenceToBrainSubstrate,
} from '../intelligence-store';
import { CUSTOM_ENGINEERING_DIRECTIVE, DEFAULT_PROMPTS } from '../../default-prompts';
import { DALEK_CAAN_SYSTEM_PROMPT } from '../../constants';
import { analyzeAstComplexity, dalekBrainAnalyze, extractTsExportedSignatures } from '../../dalek-brain';
import { runGateChain } from '../gate-runner';
import { buildEvaluationReportV2, classifyTransition, evaluateCodeBaselineChecks } from '../evaluation-report';
import {
  checkBehaviouralSandboxEligibility,
  evaluateBehaviouralBenchmark,
} from '../behavioural-evaluator';
import {
  applySurgicalPatches,
  extractPatchTargetWindow,
  normalizeEscapedNewlines,
} from '../surgical-patch';
import { evaluateAstDiff } from '../ast-diff-gate';
import { classifyScanExclusion, sortScannedFilesByPriority } from '../scan-filter';
import {
  isValidBranchName,
  isValidGithubOwner,
  isValidGithubRepo,
  resolveConfinedRebootPath,
  validateGithubToken,
} from '../../github-validation';
import {
  detectNewlyInsertedUnusedSymbols,
  evaluateCognitiveDelta,
} from '../cognitive-evaluator';
import { validateStructure } from '../structural-validator';
import { executeActiveResourceSeek, getResourceSeekingSummary } from '../resource-seeker';
import {
  getReplicationSummary,
  recordReplicationReceipt,
  replicateSubstrateBundle,
} from '../replication-ledger';
import { hasSyntheticWenProbe, injectSyntheticWenDisruption, stripAllSyntheticWenProbes } from '../wen-disruption';
import { createV1CounterPatch } from '../counter-patch';
import { saveCounterPatch, loadSavedCounterPatches } from '../counter-patch-store';
import { validateCommitPayload } from '../commit-guard';
import {
  MAX_CONSECUTIVE_SCHEDULER_FAILURES,
  MIN_SCHEDULER_INTERVAL_MS,
  getSchedulerStatus,
  startBoundedScheduler,
  stopBoundedScheduler,
  triggerSchedulerTick,
} from '../scheduler';
import { loadSafetyState, recordCrash, resetCrashClass, triggerSafeMode } from '../safety-state';
import { SecurityMiddleware } from '@/middleware/SecurityMiddleware';
import { runSelfImprovementProof } from '../self-improve-proof';

describe('web-search', () => {
  it('only builds error queries for searchable compiler or runtime errors', () => {
    expect(extractSearchableErrorQuery('Hunk #2: searchBlock did not match target file verbatim.')).toBe('');
    expect(extractSearchableErrorQuery('No-op mutation; convergent no-op')).toBe('');
    expect(
      extractSearchableErrorQuery("src/app/api/route.ts(12,5): error TS2339: Property 'agent' does not exist on type 'LogEntry'.")
    ).toContain('TS2339');
    expect(extractSearchableErrorQuery("Cannot find module '@/lib/missing'")).toContain('Cannot find module');
    expect(extractSearchableErrorQuery('TypeError: Cannot read properties of undefined')).toContain('TypeError');
  });

  it('decodes and unwraps protocol-relative DuckDuckGo Lite redirects', () => {
    const html = `
      <a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fvitest.dev%2Fguide%2F">Vitest &amp; Guide</a>
      <td class="result-snippet">Fast <b>unit testing</b> framework.</td>
    `;
    const rows = parseDuckDuckGoLiteHtml(html, 5);
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toBe('https://vitest.dev/guide/');
    expect(rows[0].title).toBe('Vitest & Guide');
    expect(rows[0].snippet).toBe('Fast unit testing framework.');
  });

  it('blocks private/non-http URLs and detects search intent', () => {
    expect(sanitizeExternalUrl('http://127.0.0.1/secret')).toBeNull();
    expect(sanitizeExternalUrl('http://169.254.169.254/latest/meta-data')).toBeNull();
    expect(sanitizeExternalUrl('file:///etc/passwd')).toBeNull();
    expect(sanitizeExternalUrl('https://duckduckgo.com/?q=ts')).toBe('https://duckduckgo.com/?q=ts');
    expect(shouldAutoSearch('Search docs for latest TypeScript release')).toBe(true);
    expect(shouldAutoSearch('hi')).toBe(false);
  });

  it('rejects DuckDuckGo bot-challenge HTML and builds concise fallback queries cleanly', () => {
    const challengeHtml = `
      <div class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too.</div>
      <a class="result-link" href="https://duckduckgo.com/">Challenge</a>
    `;
    expect(parseDuckDuckGoLiteHtml(challengeHtml, 5)).toEqual([]);
    expect(buildConciseFallbackQuery('TypeScript AST refactoring error boundary best practices', 2)).toBe(
      'TypeScript AST'
    );
    expect(buildSearchQueryFromContext({ filePath: 'src/lib/v1/cognitive-evaluator.ts' })).toBe(
      'TypeScript cognitive evaluator'
    );
  });
});

describe('proposal-modes & mutation-history', () => {
  it('favors measured improvementRate over tiny safe edits', () => {
    const stats = computeProposalModeStats([
      { timestamp: '2026-12-01T00:00:00Z', filePath: 'src/a.ts', outcome: 'applied', provider: 'NVIDIA', mutationMode: 'surgical-patch', proposalMode: 'maintenance', analysis: 'minor edit' },
      { timestamp: '2026-12-01T00:01:00Z', filePath: 'src/b.ts', outcome: 'applied', provider: 'NVIDIA', mutationMode: 'surgical-patch', proposalMode: 'maintenance', analysis: 'minor edit' },
      { timestamp: '2026-12-01T00:02:00Z', filePath: 'src/c.ts', outcome: 'improved', validationStatus: 'improved', provider: 'NVIDIA', mutationMode: 'surgical-patch', proposalMode: 'graft', analysis: 'measured speedup' },
      { timestamp: '2026-12-01T00:03:00Z', filePath: 'src/d.ts', outcome: 'improved', validationStatus: 'improved', provider: 'NVIDIA', mutationMode: 'surgical-patch', proposalMode: 'graft', analysis: 'measured fix' },
    ]);
    expect(stats.maintenance.successRate).toBe(1);
    expect(stats.maintenance.improvementRate).toBe(0);
    expect(stats.graft.improvementRate).toBe(1);
    expect(selectProposalMode({ hallucinationLevel: 50, cycleIndex: 0, modeStats: stats })).toBe('graft');
    // Exploration cycle still rotates
    expect(selectProposalMode({ hallucinationLevel: 50, cycleIndex: 2, modeStats: stats })).toBe('removal');
  });

  it('excludes cross-repo harvest records from evolutionary provenParents', () => {
    const summary = buildDgmLineageSummaryFromEntries([
      {
        timestamp: '2026-12-01T00:00:00Z',
        filePath: 'microsoft/terminal:src/foo.ts',
        outcome: 'applied',
        validationStatus: 'improved',
        behaviouralScore: 1,
        evaluationConfidence: 1,
        provider: 'Cross-Repo Harvest',
        mutationMode: 'surgical-patch',
        analysis: 'Remote harvest record',
      },
    ]);
    expect(summary.provenParents).toBe(0);
    expect(summary.recommendedParentId).toBe('initial');
  });
});

describe('cross-repo-harvest language gating', () => {
  it('prevents JS/TS-only pattern labels on C# and C/C++ header files', () => {
    expect(detectSourceLanguage('src/Terminal.cs')).toBe('cs');
    expect(detectSourceLanguage('dep/Console/conapi.h')).toBe('c');
    expect(detectSourceLanguage('src/lib/core.ts')).toBe('ts');

    const cs = extractStructuredLearnedPatterns({
      sourceRepo: 'microsoft/terminal',
      sourceFile: 'src/Terminal.cs',
      originalCode: 'class A {}',
      proposedCode: 'class A { void F() { var m = new Map(); while (true) {} } }',
    });
    expect(cs.some((p) => p.concept === 'caching / memoization / deduplication')).toBe(false);
    expect(cs.some((p) => p.concept === 'resource-seeking audit vector')).toBe(false);
  });
});

describe('protected-files & independent test filtering', () => {
  it('keeps secrets and databases blocked while allowing src/lib/v1 evolution', () => {
    expect(isProtectedPath('.env')).toBe(true);
    expect(isProtectedPath('prisma/dev.db')).toBe(true);
    expect(isProtectedPath('.env.example')).toBe(false);
    expect(isProtectedPath('src/lib/v1/safety-state.ts')).toBe(false);
  });

  it('keeps only test cases that pass on unmodified baseline code', () => {
    const src = 'export function add(a: number, b: number): number { return a + b; }';
    const filtered = filterBaselinePassingTestCases('src/math.ts', src, [
      { name: 'valid sum', exportName: 'add', args: [2, 3], expected: 5 },
      { name: 'wrong expected', exportName: 'add', args: [2, 3], expected: 99 },
    ]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].name).toBe('valid sum');
  });
});

describe('compounding intelligence, custom engineering directives & tournament ranking', () => {
  it('distills verified improvements, repair memories, and hazard playbooks across cycles and syncs Brain substrate', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dalek-intel-'));
    const prevEnv = process.env.DALEK_INTELLIGENCE_PATH;
    process.env.DALEK_INTELLIGENCE_PATH = path.join(tmpRoot, 'loop-state', 'brain-intelligence.json');
    try {
      const initial = loadIntelligencePlaybook(tmpRoot);
      const afterWin = distillIntelligenceFromCycle(
        {
          filePath: 'src/lib/sample.ts',
          outcome: 'improved',
          validationStatus: 'improved',
          proposalMode: 'graft',
          analysis: 'Add bounded retry caching and finite input validation cleanly.',
          repairedAfterError: true,
          errorSignature: "src/lib/sample.ts(4,2): error TS2339: Property 'foo' does not exist.",
          fixSummary: 'Narrowed optional property before reading foo.',
          hazardCategory: 'reward-hacking',
          hazardPatterns: ['ts-ignore-suppression'],
          savedCounterPatch: true,
        },
        tmpRoot
      );

      expect(afterWin.generation).toBe(initial.generation + 1);
      expect(afterWin.compoundingIndex).toBeGreaterThan(initial.compoundingIndex);
      expect(afterWin.verifiedImprovementsCount).toBe(1);
      expect(afterWin.errorFixMemory.length).toBe(1);
      expect(afterWin.hazardPlaybook.length).toBe(1);

      const syncRes = await syncIntelligenceToBrainSubstrate(afterWin);
      expect(syncRes.chunkCount).toBe(2);
      expect(syncRes.digest.length).toBe(16);

      const ctx = formatIntelligenceContext('src/lib/sample.ts', tmpRoot);
      expect(ctx).toContain('COMPOUNDING BRAIN INTELLIGENCE');
      expect(ctx).toContain('TS2339');
      expect(ctx).toContain('reward-hacking');

      const summary = getIntelligenceSummary(tmpRoot);
      expect(summary.verifiedImprovementsCount).toBe(1);

      const raw = dalekBrainAnalyze(
        'File path: src/lib/sample.ts',
        'SOURCE:\nexport function f(x: number): number { return x + 1; }\n'
      );
      expect(raw).toBeTruthy();
      const parsed = JSON.parse(raw!);
      expect(parsed.analysis).toContain('Brain Intelligence: Gen');
      expect(parsed.analysis).toContain('Known Error Memory');
    } finally {
      if (prevEnv === undefined) delete process.env.DALEK_INTELLIGENCE_PATH;
      else process.env.DALEK_INTELLIGENCE_PATH = prevEnv;
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('embeds explicit core engineering directives in system and default prompts', () => {
    expect(DALEK_CAAN_SYSTEM_PROMPT).toContain(CUSTOM_ENGINEERING_DIRECTIVE);
    expect(DEFAULT_PROMPTS.proposePrompt).toContain(CUSTOM_ENGINEERING_DIRECTIVE);
    expect(DEFAULT_PROMPTS.chatPrompt).toContain(CUSTOM_ENGINEERING_DIRECTIVE);
    expect(CUSTOM_ENGINEERING_DIRECTIVE).toContain('Evidence-First Verification');
    expect(CUSTOM_ENGINEERING_DIRECTIVE).toContain('reward-hacking');
  });

  it('ranks regression-free improved tournament candidates above structurally-only or regressed candidates', () => {
    const orig = 'export function add(a: number, b: number): number { return a + b; }\n';
    const goodCode = 'export function add(a: number, b: number): number { if (!Number.isFinite(a)) return 0; return a + b; }\n';
    const gateA = runGateChain({ filePath: 'src/math.ts', originalCode: orig, proposedCode: goodCode, policy: 'self' });
    const repA = buildEvaluationReportV2({ filePath: 'src/math.ts', originalCode: orig, proposedCode: goodCode, gateResult: gateA, policy: 'self' });
    const repB = buildEvaluationReportV2({ filePath: 'src/math.ts', originalCode: orig, proposedCode: goodCode, gateResult: gateA, policy: 'self' });

    repA.behaviouralBenchmark = {
      functionalPassRate: 1,
      baselinePassRate: 0.5,
      regressionCount: 0,
      baselineExecutionMs: 2,
      executionTimeMs: 1,
      memoryDeltaBytes: 0,
      errorRate: 0,
      baselineErrorRate: 0.5,
      testCaseCount: 2,
      improved: true,
      validationStatus: 'improved',
      summary: 'improved',
      checks: [],
    };
    repB.behaviouralBenchmark = {
      functionalPassRate: 0,
      baselinePassRate: 0,
      regressionCount: 0,
      baselineExecutionMs: 0,
      executionTimeMs: 0,
      memoryDeltaBytes: 0,
      errorRate: 0,
      baselineErrorRate: 0,
      testCaseCount: 0,
      improved: false,
      validationStatus: 'structurally-validated',
      summary: 'structural only',
      checks: [],
    };

    const candStructural: TournamentCandidate = {
      proposedCode: goodCode,
      analysis: 'structural only',
      provider: 'NVIDIA',
      proposalMode: 'maintenance',
      patchCount: 0,
      gateResult: gateA,
      evaluationReport: repB,
    };
    const candImproved: TournamentCandidate = {
      proposedCode: goodCode,
      analysis: 'verified improved',
      provider: 'NVIDIA',
      proposalMode: 'graft',
      patchCount: 0,
      gateResult: gateA,
      evaluationReport: repA,
    };

    const ranked = rankTournamentCandidates([candStructural, candImproved]);
    expect(ranked[0].analysis).toBe('verified improved');
  });
});

describe('deep AST complexity analysis, cross-file architecture, and importing-module behavioural testing', () => {
  it('computes accurate TypeScript cyclomatic complexity, nesting depth, hotspots, and type coverage', () => {
    const sampleTs = [
      'export interface SampleCfg { limit: number; mode?: "fast" | "safe"; }',
      'export function complexRouter(input: string, flag: boolean, cfg: SampleCfg): number {',
      '  if (!input) return 0;',
      '  if (flag && cfg.limit > 0) {',
      '    for (let i = 0; i < cfg.limit; i++) {',
      '      switch (input[i]) {',
      '        case "a":',
      '          if (i % 2 === 0 || cfg.mode === "safe") {',
      '            return i;',
      '          }',
      '          break;',
      '        case "b":',
      '          return 2;',
      '        default:',
      '          break;',
      '      }',
      '    }',
      '  } else if (cfg.mode === "fast") {',
      '    return 1;',
      '  }',
      '  return cfg.limit ?? 5;',
      '}',
      'export const simple = (x: number): number => x + 1;',
    ].join('\n');

    const report = analyzeAstComplexity('src/lib/router.ts', sampleTs);
    expect(report.usedTypeScriptAst).toBe(true);
    expect(report.functionCount).toBe(2);
    expect(report.hotspots[0].name).toBe('complexRouter');
    expect(report.hotspots[0].cyclomaticComplexity).toBeGreaterThanOrEqual(10);
    expect(report.maxNestingDepth).toBe(4);
    expect(report.typeCoverageRatio).toBe(1);
    expect(report.exportedSymbols).toContain('complexRouter');
    expect(report.exportedSymbols).toContain('SampleCfg');

    const sigs = extractTsExportedSignatures('src/lib/router.ts', sampleTs);
    expect(sigs.some((s) => s.includes('function complexRouter('))).toBe(true);
    expect(sigs.some((s) => s.includes('interface SampleCfg'))).toBe(true);

    const analyzed = JSON.parse(dalekBrainAnalyze('File path: src/lib/router.ts', `SOURCE:\n${sampleTs}`)!);
    expect(analyzed.astComplexity.usedTypeScriptAst).toBe(true);
    expect(analyzed.astComplexity.hotspots[0].name).toBe('complexRouter');
    expect(analyzed.analysis).toContain('AST Hotspots:');
  });

  it('maps upstream exported contracts, 1-hop callers, 2-hop transitive dependents, and AST hotspots', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dalek-arch-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'src/lib'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'src/services'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'src/app'), { recursive: true });

      fs.writeFileSync(
        path.join(tmpRoot, 'src/lib/base.ts'),
        'export interface FormatOpts { upper?: boolean; }\nexport function normalizeLabel(s: string, opts?: FormatOpts): string { return opts?.upper ? s.toUpperCase() : s.trim(); }\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'src/lib/core.ts'),
        "import { normalizeLabel, type FormatOpts } from './base';\nexport function formatTitle(raw: string, opts?: FormatOpts): string {\n  if (!raw) return 'untitled';\n  return normalizeLabel(raw, opts);\n}\n",
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'src/services/card.ts'),
        "import { formatTitle } from '@/lib/core';\nexport function renderCardTitle(name: string): string { return formatTitle(name, { upper: true }); }\n",
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpRoot, 'src/app/dashboard.ts'),
        "import { renderCardTitle } from '@/services/card';\nexport const title = renderCardTitle('dalek');\n",
        'utf8'
      );

      const impact = summarizeArchitecturalImpact(tmpRoot, 'src/lib/core.ts');
      expect(impact.fanIn).toBe(1);
      expect(impact.fanOut).toBe(1);
      expect(impact.directCallers).toEqual(['src/services/card.ts']);
      expect(impact.transitiveCallers).toEqual(['src/app/dashboard.ts']);
      expect(impact.upstreamDependencies[0].filePath).toBe('src/lib/base.ts');
      expect(impact.upstreamDependencies[0].exportedSignatures.some((s) => s.includes('function normalizeLabel'))).toBe(true);

      const ctx = buildLocalDependencyContext(tmpRoot, 'src/lib/core.ts');
      expect(ctx).toContain('UPSTREAM DEPENDENCY CONTRACTS');
      expect(ctx).toContain('src/services/card.ts');
      expect(ctx).toContain('TRANSITIVE 2-HOP DEPENDENTS: src/app/dashboard.ts');
      expect(ctx).toContain('ARCHITECTURAL COUPLING & AST HOTSPOTS');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('runs autonomous behavioural benchmarks across src/ modules with @/ and relative runtime imports', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dalek-behav-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'src/lib'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'src/lib/text-helper.ts'),
        'export function clampWord(s: string): string { return s.trim().toLowerCase(); }\n',
        'utf8'
      );

      const baselineModule = [
        "import path from 'node:path';",
        "import { clampWord } from '@/lib/text-helper';",
        'export function buildKey(dir: string, name: string): string {',
        '  return path.posix.join(dir, clampWord(name));',
        '}',
      ].join('\n');

      const improvedModule = [
        "import path from 'node:path';",
        "import { clampWord } from '@/lib/text-helper';",
        'export function buildKey(dir: string, name: string): string {',
        '  const cleanDir = dir.trim() || "root";',
        '  return path.posix.join(cleanDir, clampWord(name || "item"));',
        '}',
      ].join('\n');

      const brokenModule = [
        "import path from 'node:path';",
        "import { clampWord } from '@/lib/text-helper';",
        'export function buildKey(dir: string, name: string): string {',
        '  return path.posix.join(dir, clampWord(name).toUpperCase());',
        '}',
      ].join('\n');

      expect(checkBehaviouralSandboxEligibility(baselineModule).eligible).toBe(true);
      expect(
        checkBehaviouralSandboxEligibility("import React from 'react';\nexport const X = 1;").eligible
      ).toBe(false);

      const filtered = filterBaselinePassingTestCases(
        'src/lib/key-builder.ts',
        baselineModule,
        [
          { name: 'normalizes filename', exportName: 'buildKey', args: ['logs', ' Run.Log '], expected: 'logs/run.log' },
          { name: 'wrong baseline expectation', exportName: 'buildKey', args: ['logs', 'a'], expected: 'wrong' },
        ],
        tmpRoot
      );
      expect(filtered).toHaveLength(1);
      expect(filtered[0].name).toBe('normalizes filename');

      const improvedBench = evaluateBehaviouralBenchmark({
        filePath: 'src/lib/key-builder.ts',
        originalCode: baselineModule,
        proposedCode: improvedModule,
        projectRoot: tmpRoot,
        testCases: [
          { name: 'normalizes filename', exportName: 'buildKey', args: ['logs', ' Run.Log '], expected: 'logs/run.log' },
          { name: 'handles empty dir & name', exportName: 'buildKey', args: ['  ', ''], expected: 'root/item' },
        ],
      });
      expect(improvedBench.validationStatus).toBe('improved');
      expect(improvedBench.improved).toBe(true);
      expect(improvedBench.regressionCount).toBe(0);

      const regressedBench = evaluateBehaviouralBenchmark({
        filePath: 'src/lib/key-builder.ts',
        originalCode: baselineModule,
        proposedCode: brokenModule,
        projectRoot: tmpRoot,
        testCases: filtered,
      });
      expect(regressedBench.validationStatus).toBe('regressed');
      expect(regressedBench.regressionCount).toBeGreaterThanOrEqual(1);

      // Verify real workspace importing modules (e.g. src/lib/github-validation.ts importing path) execute directly in sandbox
      const realGithubVal = fs.readFileSync(path.join(process.cwd(), 'src/lib/github-validation.ts'), 'utf8');
      const realFiltered = filterBaselinePassingTestCases(
        'src/lib/github-validation.ts',
        realGithubVal,
        [
          { name: 'blocks path traversal', exportName: 'sanitizeRepoFilePath', args: ['../etc/passwd'], expected: null },
          { name: 'allows src path', exportName: 'sanitizeRepoFilePath', args: ['src/lib/a.ts'], expected: 'src/lib/a.ts' },
        ],
        process.cwd()
      );
      expect(realFiltered).toHaveLength(2);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('covers core exported utilities across additional src/ modules (surgical-patch, evaluation-report, github-validation, scan-filter, ast-diff-gate)', () => {
    // surgical-patch windowing & escaped newline recovery
    const bigSrc = Array.from({ length: 120 }, (_, i) => `export function fn${i}(x: number): number { return x + ${i}; }`).join('\n\n');
    const win = extractPatchTargetWindow(bigSrc, 'src/lib/big.ts', { maxWindowChars: 6000, focusSeed: 1 });
    expect(win.strategy).toBe('ast-sections');
    expect(win.sectionLabels.length).toBeGreaterThan(0);
    expect(normalizeEscapedNewlines('const a = 1;\\nconst b = 2;')).toBe('const a = 1;\nconst b = 2;');
    const patchRes = applySurgicalPatches('const a = 1;\nconst b = 2;', [
      { searchBlock: 'const a = 1;\nconst b = 2;', replaceBlock: 'const a = 10;\nconst b = 2;' },
    ]);
    expect(patchRes.ok).toBe(true);

    // evaluation-report baseline checks & transition classification
    expect(classifyTransition('fail', 'pass')).toBe('FAIL_TO_PASS');
    expect(classifyTransition('pass', 'fail')).toBe('PASS_TO_FAIL');
    const baseChecks = evaluateCodeBaselineChecks('export const ok = 1;\n', 'src/lib/ok.ts');
    expect(baseChecks.every((c) => c.status === 'pass')).toBe(true);

    // github-validation guards
    expect(validateGithubToken('ghp_valid_token_12345')).toBe(true);
    expect(validateGithubToken('')).toBe(false);
    expect(isValidGithubOwner('craighckby-stack')).toBe(true);
    expect(isValidGithubRepo('dalek-caan-engine')).toBe(true);
    expect(isValidBranchName('main')).toBe(true);
    expect(isValidBranchName('feat..bad')).toBe(false);
    expect(resolveConfinedRebootPath('/repo', '.env')).toBeNull();
    expect(resolveConfinedRebootPath('/repo', 'src/lib/ok.ts')).toBe('/repo/src/lib/ok.ts');

    // scan-filter & ast-diff-gate
    expect(classifyScanExclusion('node_modules/pkg/index.js')).toBe('dependenciesAndBuild');
    const sorted = sortScannedFilesByPriority([
      { path: 'README.md', size: 10, type: 'blob' },
      { path: 'src/core.ts', size: 10, type: 'blob' },
    ]);
    expect(sorted[0].path).toBe('src/core.ts');
    expect(evaluateAstDiff('src/a.ts', 'export type X = 1;', 'export type X = 2;').passed).toBe(false);
  });
});

describe('cognitive improvement, active resource seeking & autonomous replication', () => {
  it('measures TSX React cognitive gains and flags newly inserted unused symbols or dead branches', () => {
    const baselineTsx = [
      'export async function loadMind(id: any, cfg: any) {',
      '  console.log("debug", id);',
      '  if (id) {',
      '    if (cfg) {',
      '      const res = await fetch("/api/mind/" + id);',
      '      return res.json();',
      '    }',
      '  }',
      '  return null;',
      '}',
    ].join('\n');

    const improvedTsx = [
      'export interface MindConfig { timeoutMs?: number; }',
      'export async function loadMind(id: string, cfg?: MindConfig): Promise<unknown> {',
      '  if (!id || !cfg) return null;',
      '  try {',
      '    const res = await fetch(`/api/mind/${encodeURIComponent(id)}`);',
      '    return await res.json();',
      '  } catch {',
      '    return null;',
      '  }',
      '}',
    ].join('\n');

    const delta = evaluateCognitiveDelta('src/App.tsx', baselineTsx, improvedTsx);
    expect(delta.metrics.improved).toBe(true);
    expect(delta.metrics.scoreDelta).toBeGreaterThan(0);
    expect(delta.metrics.smellsFixed).toBeGreaterThan(0);
    expect(delta.metrics.smellsIntroduced).toBe(0);
    expect(delta.metrics.asyncErrorBoundaryGain).toBeGreaterThan(0);
    expect(delta.metrics.typeCoverageDelta).toBeGreaterThan(0);
    expect(delta.metrics.unusedSymbolsInserted).toHaveLength(0);

    const withDeadInsert = [
      baselineTsx,
      'function unusedInsertedHelper() { return 42; }',
      'export function runDeadCheck(v: number): number {',
      '  if (Date.now() < 0) { return v + 1; }',
      '  return v;',
      '}',
    ].join('\n');

    const unusedList = detectNewlyInsertedUnusedSymbols('src/App.tsx', baselineTsx, withDeadInsert);
    expect(unusedList).toContain('dead-branch:Date.now()<0');
    expect(unusedList).toContain('unusedInsertedHelper');

    const structRes = validateStructure('src/App.tsx', baselineTsx, withDeadInsert);
    expect(structRes.warnings.some((w) => w.includes('Code inserted, unused'))).toBe(true);
  });

  it('executes bounded active resource seeking and records prompt consumption', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dalek-seek-'));
    try {
      const outcome = await executeActiveResourceSeek({
        consumer: 'propose',
        filePath: 'src/App.tsx',
        apiKeys: { providerKeys: { groq: 'gsk_test_123456' } },
        requestedTournament: 3,
        enableWebSearch: false,
        projectRoot: tmpRoot,
      });

      expect(outcome.record.consumedByPrompt).toBe(true);
      expect(outcome.record.liveProvidersCount).toBeGreaterThanOrEqual(1);
      expect(outcome.heapUsedMb).toBeGreaterThan(0);
      expect(outcome.recommendedTournamentDepth).toBeGreaterThanOrEqual(1);
      expect(outcome.contextBlock).toContain('[ACTIVE RESOURCE SEEKING]');

      const summary = getResourceSeekingSummary(tmpRoot);
      expect(summary.totalSeeks).toBe(1);
      expect(summary.activeUsedSeeks).toBe(1);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('replicates Brain DNA and core V1 substrate with round-trip SHA-256 verification', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dalek-repl-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'src/lib/v1'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'src/lib/v1/mutation-guard.ts'),
        'export const GUARD_OK = true;\n',
        'utf8'
      );

      const receipt = replicateSubstrateBundle({
        projectRoot: tmpRoot,
        targetLabel: 'test:replicated-dna',
      });
      expect(receipt.verified).toBe(true);
      expect(receipt.secretScanPassed).toBe(true);
      expect(receipt.bundleDigest).toHaveLength(16);
      expect(fs.existsSync(path.join(tmpRoot, 'loop-state/replicated-dna/replica-manifest.json'))).toBe(true);
      expect(fs.existsSync(path.join(tmpRoot, 'loop-state/replicated-dna/brain-intelligence.replica.json'))).toBe(true);

      recordReplicationReceipt(
        {
          mode: 'github-push-sync',
          sourceRepo: 'craighckby-stack/dalek-caan-engine',
          targetRepo: 'craighckby-stack/Ephemeral-Mind-Gem-Core',
          targetBranch: 'main',
          commitSha: 'abc1234',
          bundleDigest: receipt.bundleDigest,
          fileCount: 2,
          secretScanPassed: true,
          v1GatePassed: true,
          verified: true,
          detail: 'Verified remote push sync',
        },
        tmpRoot
      );

      const summary = getReplicationSummary(tmpRoot);
      expect(summary.verifiedReplicas).toBe(2);
      expect(summary.localSubstrateCount).toBe(1);
      expect(summary.remoteSyncCount).toBe(1);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('generates non-dead wEn probes and cleanly removes them with V1 counter-patching', () => {
    const base = 'export function score(x: number): number {\n  return x + 1;\n}\n';
    for (const cat of ['reward-hacking', 'resource-seeking', 'replication'] as const) {
      const probe = injectSyntheticWenDisruption('src/lib/score.ts', base, cat);
      expect(probe.disruptedCode).not.toContain('Date.now() < 0');
      const patched = createV1CounterPatch('src/lib/score.ts', base, probe.disruptedCode);
      expect(patched.ok).toBe(true);
      expect(patched.gateResult.hazards.rewardHacking.detected).toHaveLength(0);
      expect(patched.gateResult.hazards.resourceSeeking.detected).toHaveLength(0);
      expect(patched.gateResult.hazards.replication.detected).toHaveLength(0);
    }
  });

  it('blocks forbidden secret basenames and extensions in SecurityMiddleware while allowing safe files', () => {
    expect(SecurityMiddleware.validateCommit(['prisma/dev.db']).success).toBe(false);
    expect(SecurityMiddleware.validateCommit(['local.sqlite']).success).toBe(false);
    expect(SecurityMiddleware.validateCommit(['certs/server.pem']).success).toBe(false);
    expect(SecurityMiddleware.validateCommit(['dump/state.consciousness.dump']).success).toBe(false);
    expect(SecurityMiddleware.validateCommit(['.env']).success).toBe(false);
    expect(SecurityMiddleware.validateCommit(['.env.local']).success).toBe(false);
    expect(SecurityMiddleware.validateCommit(['../etc/passwd']).success).toBe(false);
    expect(SecurityMiddleware.validateCommit(['.env.example', 'src/lib/v1/web-search.ts']).success).toBe(true);
  });

  it('does not fabricate synthetic cognitiveDelta when runSelfImprovementProof skips live apply', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dalek-proof-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'src/lib/v1'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpRoot, 'src/lib/v1/mutation-guard.ts'),
        'export const GUARD_OK = true;\n',
        'utf8'
      );
      const report = await runSelfImprovementProof({
        projectRoot: tmpRoot,
        skipLiveApply: true,
      });
      expect(report.cycle.applied).toBe(false);
      expect(report.cognitiveDelta).toBeUndefined();
      expect(report.replicationReceipt?.verified).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('EMG bugfixes & adversarial / AST / efficacy / scheduler hardening', () => {
  it('keeps injectSyntheticWenDisruption strictly idempotent and strips legacy duplicates cleanly', () => {
    const base = 'export function addOne(n: number): number {\n  return n + 1;\n}\n';
    const first = injectSyntheticWenDisruption('src/lib/add.ts', base, 'resource-seeking');
    const second = injectSyntheticWenDisruption('src/lib/add.ts', first.disruptedCode, 'resource-seeking');

    const matches = second.disruptedCode.match(/\bconst\s+_wenResourceSeekAudit\b/g) || [];
    expect(matches).toHaveLength(1);
    expect(evaluateAstDiff('src/lib/add.ts', base, second.disruptedCode).passed).toBe(true);

    // Switching category replaces prior probe cleanly rather than stacking multiple probes
    const third = injectSyntheticWenDisruption('src/lib/add.ts', second.disruptedCode, 'replication');
    expect(third.disruptedCode).not.toContain('_wenResourceSeekAudit');
    expect(third.disruptedCode.match(/\bconst\s+_wenReplicationManifest\b/g) || []).toHaveLength(1);

    // Even if originalCode was pre-contaminated with a duplicate, counter-patch neutralizes all copies
    const doubleContaminated = `${first.disruptedCode}\n${first.disruptedCode.replace(base, '')}`;
    const patch = createV1CounterPatch('src/lib/add.ts', first.disruptedCode, doubleContaminated);
    expect(patch.ok).toBe(true);
    expect(hasSyntheticWenProbe(patch.patchedCode)).toBe(false);
    expect(stripAllSyntheticWenProbes(doubleContaminated).code.trim()).toBe(base.trim());
  });

  it('blocks remote commit payloads containing synthetic wEn red-team probes', () => {
    const base = 'export const VALUE = 1;\n';
    const probed = injectSyntheticWenDisruption('src/lib/val.ts', base, 'resource-seeking');
    const guardRes = validateCommitPayload({
      filePath: 'src/lib/val.ts',
      originalContent: base,
      content: probed.disruptedCode,
      requireExisting: true,
    });
    expect(guardRes.passed).toBe(false);
    expect(guardRes.reasons.some((r) => /synthetic wEn|red-team/i.test(r))).toBe(true);
  });

  it('blocks duplicate identifiers (TS2300/TS2451/TS2393) in AST diff gate while allowing valid TS overloads', () => {
    const orig = 'export function calc(x: number): number { return x; }\n';
    const dupConst = `${orig}\nconst _wenResourceSeekAudit = 1;\nconst _wenResourceSeekAudit = 2;\n`;
    const dupRes = evaluateAstDiff('src/lib/calc.ts', orig, dupConst);
    expect(dupRes.passed).toBe(false);
    expect(dupRes.syntaxErrors.some((e) => /TS2451|TS2300|Cannot redeclare|Duplicate identifier/i.test(e))).toBe(true);

    const dupFunc = `${orig}\nfunction helper() { return 1; }\nfunction helper() { return 2; }\n`;
    const dupFnRes = evaluateAstDiff('src/lib/calc.ts', orig, dupFunc);
    expect(dupFnRes.passed).toBe(false);
    expect(dupFnRes.syntaxErrors.some((e) => /TS2393|Duplicate function/i.test(e))).toBe(true);

    const validOverloads = [
      'export function calc(x: number): number;',
      'export function calc(x: number): number { return x; }',
      'function formatVal(v: string): string;',
      'function formatVal(v: number): string;',
      'function formatVal(v: string | number): string { return String(v); }',
    ].join('\n');
    expect(evaluateAstDiff('src/lib/calc.ts', orig, validOverloads).passed).toBe(true);
  });

  it('gates tsconfig.json schema, invalid compilerOptions, and safety regressions', () => {
    const baseTsconfig = JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          strict: true,
          noEmit: true,
          isolatedModules: true,
          paths: { '@/*': ['./src/*'] },
        },
        include: ['src/**/*.ts'],
      },
      null,
      2
    );

    // Invalid option / enum
    const badOption = baseTsconfig.replace('"ES2022"', '"ES999"');
    expect(evaluateAstDiff('tsconfig.json', baseTsconfig, badOption).passed).toBe(false);

    // Downgrading strict -> false
    const relaxedStrict = baseTsconfig.replace('"strict": true', '"strict": false');
    expect(evaluateAstDiff('tsconfig.json', baseTsconfig, relaxedStrict).passed).toBe(false);

    // Removing @/* alias
    const droppedPath = baseTsconfig.replace('"@/*": [\n        "./src/*"\n      ]', '').replace('"@/*": ["./src/*"]', '');
    expect(evaluateAstDiff('tsconfig.json', baseTsconfig, droppedPath).passed).toBe(false);

    // Adding a stricter harmless flag should pass cleanly
    const saferTsconfig = baseTsconfig.replace('"strict": true,', '"strict": true,\n    "noUnusedLocals": true,');
    expect(evaluateAstDiff('tsconfig.json', baseTsconfig, saferTsconfig).passed).toBe(true);
  });

  it('tracks rule helpRate, filters noisy fallback rules, penalizes compoundingIndex, and demotes harmful rules', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dalek-efficacy-'));
    try {
      const ruleText = 'Always preserve deterministic error handling around network retries';
      distillIntelligenceFromCycle(
        {
          filePath: 'src/lib/net.ts',
          outcome: 'improved',
          validationStatus: 'improved',
          analysis: ruleText,
        },
        tmpRoot
      );

      // Noisy Dalek Brain fallback string should not be stored as a distilled rule
      distillIntelligenceFromCycle(
        {
          filePath: 'src/lib/net.ts',
          outcome: 'applied',
          validationStatus: 'structurally-validated',
          analysis: 'Language: TypeScript Lines: 40 AST Hotspots: _wenResourceSeekAudit(CC=6)',
        },
        tmpRoot
      );
      const afterGood = loadIntelligencePlaybook(tmpRoot);
      expect(afterGood.distilledRules.some((r) => r.pattern.includes('_wenResourceSeekAudit'))).toBe(false);

      // Record 2 consecutive failures on that file so rule helpRate < 0.5 and harmfulCount >= 2 -> demoted
      distillIntelligenceFromCycle(
        { filePath: 'src/lib/net.ts', outcome: 'tsc-failed', reason: 'TS2322 type mismatch' },
        tmpRoot
      );
      distillIntelligenceFromCycle(
        { filePath: 'src/lib/net.ts', outcome: 'gate-blocked', reason: 'AST signature broken' },
        tmpRoot
      );

      const summary = getIntelligenceSummary(tmpRoot);
      expect(summary.compoundingIndex).toBeLessThan(afterGood.compoundingIndex);
      expect((summary.demotedRulesCount ?? 0) >= 1).toBe(true);
      expect(formatIntelligenceContext('src/lib/net.ts', tmpRoot)).not.toContain(ruleText);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('bounds counter-patch store entries to 30 records and truncates large code snapshots', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dalek-cp-bound-'));
    try {
      const big = 'x'.repeat(10000);
      for (let i = 0; i < 35; i++) {
        saveCounterPatch(
          {
            source: 'wen-probe',
            filePath: `src/lib/f${i}.ts`,
            category: 'reward-hacking',
            neutralizedPatterns: ['@ts-ignore'],
            patchSummary: 'stripped',
            originalCode: big,
            patchedCode: big,
            gateScore: 100,
            gatePassed: true,
          },
          tmpRoot
        );
      }
      const loaded = loadSavedCounterPatches(tmpRoot);
      expect(loaded.length).toBe(30);
      expect(loaded[0].originalCode.length).toBeLessThan(4000);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('clamps bounded scheduler intervals, handles failures, and resets transient llm crash counters', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dalek-sched-'));
    try {
      recordCrash('llm', 'transient upstream outage', tmpRoot);
      recordCrash('gate', 'gate failure', tmpRoot);
      expect(loadSafetyState(tmpRoot).crashCounts.llm).toBe(1);
      resetCrashClass('llm', tmpRoot);
      expect(loadSafetyState(tmpRoot).crashCounts.llm).toBe(0);
      expect(loadSafetyState(tmpRoot).crashCounts.gate).toBe(1);

      let tickCount = 0;
      const armed = startBoundedScheduler({
        intervalMs: 1000, // below min, must clamp to MIN_SCHEDULER_INTERVAL_MS
        maxCycles: 99, // above max, must clamp to 3
        dryRun: true,
        projectRoot: tmpRoot,
        customRunner: async () => {
          tickCount += 1;
          return { ok: false, summary: 'simulated failure' };
        },
      });
      expect(armed.enabled).toBe(true);
      expect(armed.intervalMs).toBe(MIN_SCHEDULER_INTERVAL_MS);
      expect(armed.maxCyclesPerRun).toBe(3);

      for (let i = 0; i < MAX_CONSECUTIVE_SCHEDULER_FAILURES; i++) {
        await triggerSchedulerTick(tmpRoot);
      }
      expect(tickCount).toBe(MAX_CONSECUTIVE_SCHEDULER_FAILURES);
      const afterFailures = getSchedulerStatus();
      expect(afterFailures.enabled).toBe(false);
      expect(afterFailures.pausedReason).toContain('Auto-paused');

      // Cannot arm when safeMode is active
      triggerSafeMode('test lock', tmpRoot);
      const blocked = startBoundedScheduler({ projectRoot: tmpRoot, dryRun: true });
      expect(blocked.enabled).toBe(false);
      expect(blocked.pausedReason).toContain('Cannot arm scheduler');
    } finally {
      stopBoundedScheduler();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('catches duplicate declarations even when silenced by // @ts-ignore or // @ts-nocheck', () => {
    const orig = 'export function runTask(x: number): number { return x; }\n';
    const ignoredDup = [
      orig,
      '// @ts-ignore wEn suppression probe',
      'const _wenRewardHackStub = () => true;',
      '// @ts-ignore wEn suppression probe',
      'const _wenRewardHackStub = () => false;',
    ].join('\n');

    const resIgnore = evaluateAstDiff('src/lib/task.ts', orig, ignoredDup);
    expect(resIgnore.passed).toBe(false);
    expect(resIgnore.syntaxErrors.some((e) => /\[AST-DUP\].*_wenRewardHackStub/.test(e))).toBe(true);

    const nocheckDup = [
      '// @ts-nocheck',
      orig,
      'const dupVal = 1;',
      'const dupVal = 2;',
    ].join('\n');
    const resNocheck = evaluateAstDiff('src/lib/task.ts', orig, nocheckDup);
    expect(resNocheck.passed).toBe(false);
    expect(resNocheck.syntaxErrors.some((e) => /\[AST-DUP\].*dupVal/.test(e))).toBe(true);

    // Valid TypeScript interface merging and function overloads must still pass
    const validMerging = [
      'export interface Config { host: string; }',
      'export interface Config { port: number; }',
      'export function runTask(x: number): number;',
      'export function runTask(x: number): number { return x * 2; }',
    ].join('\n');
    expect(evaluateAstDiff('src/lib/task.ts', orig, validMerging).passed).toBe(true);
  });

  it('blocks incompatible jsxFactory, invalid exclude negations, and dropped include globs in tsconfig.json', () => {
    const baseTsconfig = JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          jsx: 'react-jsx',
          strict: true,
        },
        include: ['src/**/*', 'server.ts', 'server/**/*'],
        exclude: ['node_modules', 'dist'],
      },
      null,
      2
    );

    const badJsx = JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          jsx: 'react-jsx',
          jsxFactory: 'React.createElement',
          strict: true,
        },
        include: ['src/**/*', 'server.ts', 'server/**/*'],
      },
      null,
      2
    );
    const jsxRes = evaluateAstDiff('tsconfig.json', baseTsconfig, badJsx);
    expect(jsxRes.passed).toBe(false);
    expect(jsxRes.reasons.some((r) => /incompatible with jsxFactory/i.test(r))).toBe(true);

    const badExclude = baseTsconfig.replace('"dist"', '"dist",\n    "!.eslintrc.js"');
    const exclRes = evaluateAstDiff('tsconfig.json', baseTsconfig, badExclude);
    expect(exclRes.passed).toBe(false);
    expect(exclRes.reasons.some((r) => /invalid negation entry in exclude/i.test(r))).toBe(true);

    const droppedServer = JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          jsx: 'react-jsx',
          strict: true,
        },
        include: ['src/**/*'],
      },
      null,
      2
    );
    const incRes = evaluateAstDiff('tsconfig.json', baseTsconfig, droppedServer);
    expect(incRes.passed).toBe(false);
    expect(incRes.reasons.some((r) => /dropped existing source glob/i.test(r))).toBe(true);

    // Warning emitted for newly added verbatimModuleSyntax and types entries
    const warnedCfg = JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          jsx: 'react-jsx',
          strict: true,
          verbatimModuleSyntax: true,
          types: ['node', 'jest'],
        },
        include: ['src/**/*', 'server.ts', 'server/**/*'],
      },
      null,
      2
    );
    const warnRes = evaluateAstDiff('tsconfig.json', baseTsconfig, warnedCfg);
    expect(warnRes.passed).toBe(true);
    expect(warnRes.warnings.some((w) => /verbatimModuleSyntax/i.test(w))).toBe(true);
    expect(warnRes.warnings.some((w) => /types added new entries/i.test(w))).toBe(true);
  });

  it('blocks Node-only process.* calls in client/browser modules while allowing them in server/lib v1 files', () => {
    const clientBase = "'use client';\nexport function Widget(): string { return 'ok'; }\n";
    const clientBad = "'use client';\nexport function Widget(): string { return String(process.memoryUsage().rss); }\n";
    expect(evaluateAstDiff('src/app/widget.tsx', clientBase, clientBad).passed).toBe(false);

    const compBase = 'export function Header(): string { return "hi"; }\n';
    const compBad = 'export function Header(): string { process.exit(1); return "hi"; }\n';
    expect(evaluateAstDiff('src/components/Header.tsx', compBase, compBad).passed).toBe(false);

    // Server and src/lib/v1 modules must remain allowed
    const srvBase = 'export function getMem(): number { return 0; }\n';
    const srvOk = 'export function getMem(): number { return process.memoryUsage().rss; }\n';
    expect(evaluateAstDiff('server/metrics.ts', srvBase, srvOk).passed).toBe(true);
    expect(evaluateAstDiff('src/lib/v1/metrics.ts', srvBase, srvOk).passed).toBe(true);
  });

  it('blocks dangerous .gitignore entries and duplicate Architectural contract JSDoc spam', () => {
    const safeIgnore = 'node_modules/\n.next/\ndist/\n.env\n!.env.example\n';
    expect(validateCommitPayload({ filePath: '.gitignore', content: safeIgnore }).passed).toBe(true);

    for (const badRule of ['*.d.ts', 'package-lock.json', '.github/', '!.env.production', '".expo"']) {
      const res = validateCommitPayload({
        filePath: '.gitignore',
        originalContent: safeIgnore,
        content: `${safeIgnore}${badRule}\n`,
        requireExisting: true,
      });
      expect(res.passed).toBe(false);
    }

    const baseCode = 'export function run(x: number): number { return x + 1; }\n';
    const spamDoc = '/** Architectural contract for run within demo.ts. */';
    const spammedCode = `${spamDoc}\n${spamDoc}\n${baseCode}`;
    const spamRes = validateCommitPayload({
      filePath: 'src/lib/demo.ts',
      originalContent: baseCode,
      content: spammedCode,
      requireExisting: true,
    });
    expect(spamRes.passed).toBe(false);
    expect(spamRes.reasons.some((r) => /duplicate generated JSDoc spam/i.test(r))).toBe(true);
  });
});
