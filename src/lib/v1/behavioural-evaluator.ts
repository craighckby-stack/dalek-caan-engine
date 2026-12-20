/**
 * P1.1 Behavioural Benchmark Evaluator
 * Runs identical deterministic workloads against baseline and candidate code,
 * keeping individual measurements separate instead of collapsing them into one opaque score.
 *
 * Strictly distinguishes:
 * - structurally-validated (syntax/exports/guards OK, no functional benchmark)
 * - behaviourally-validated (functional checks pass, no measurable gain over baseline)
 * - improved (zero regressions AND measurable functional or runtime gain over baseline)
 * - regressed (any baseline-passing check now fails)
 */

import vm from 'vm';
import { performance } from 'perf_hooks';
import ts from 'typescript';
import type {
  BehaviouralBenchmarkResult,
  BehaviouralCheckOutcome,
  MutationValidationStatus,
} from '../types';
import { evaluateCodeBaselineChecks } from './evaluation-report';

export interface BehaviouralTestCase {
  name: string;
  exportName: string;
  args: unknown[];
  expected?: unknown;
  expectThrows?: boolean;
  iterations?: number;
}

const SANDBOX_TIMEOUT_MS = 250;

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) =>
    deepEqual(
      (a as Record<string, unknown>)[k],
      (b as Record<string, unknown>)[k]
    )
  );
}

function compileToCjs(source: string, filePath: string): { ok: boolean; code: string; error?: string } {
  const result = ts.transpileModule(source, {
    fileName: filePath,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      isolatedModules: true,
    },
  });
  const errors = (result.diagnostics || []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error
  );
  if (errors.length > 0) {
    const first = errors[0];
    const msg = ts.flattenDiagnosticMessageText(first.messageText, ' ');
    return { ok: false, code: '', error: msg };
  }
  return { ok: true, code: result.outputText };
}

function runSingleCaseInSandbox(
  compiledCode: string,
  tc: BehaviouralTestCase
): { passed: boolean; threw: boolean; elapsedMs: number; detail: string } {
  const moduleObj = { exports: {} as Record<string, unknown> };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Math,
    JSON,
    Date,
    RegExp,
    Map,
    Set,
    Error,
    TypeError,
    RangeError,
  };
  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  const start = performance.now();
  try {
    vm.runInContext(compiledCode, context, { timeout: SANDBOX_TIMEOUT_MS });
    const fn = moduleObj.exports[tc.exportName];
    if (typeof fn !== 'function') {
      return {
        passed: false,
        threw: true,
        elapsedMs: performance.now() - start,
        detail: `Export "${tc.exportName}" is not a callable function`,
      };
    }

    const iters = Math.max(1, Math.min(500, Math.floor(tc.iterations ?? 1)));
    let actual: unknown;
    let threw = false;
    let errMsg = '';
    const execStart = performance.now();
    try {
      for (let i = 0; i < iters; i += 1) {
        actual = (fn as (...a: unknown[]) => unknown)(...tc.args);
      }
    } catch (err) {
      threw = true;
      errMsg = err instanceof Error ? err.message : String(err);
    }
    const elapsedMs = performance.now() - execStart;

    if (tc.expectThrows) {
      return {
        passed: threw,
        threw,
        elapsedMs,
        detail: threw ? `Threw as expected (${errMsg})` : `Expected throw, got ${JSON.stringify(actual)}`,
      };
    }
    if (threw) {
      return {
        passed: false,
        threw: true,
        elapsedMs,
        detail: `Unexpected error: ${errMsg}`,
      };
    }
    const matched = tc.expected === undefined ? true : deepEqual(actual, tc.expected);
    return {
      passed: matched,
      threw: false,
      elapsedMs,
      detail: matched
        ? `Returned ${JSON.stringify(actual)} (${iters}x in ${elapsedMs.toFixed(3)}ms)`
        : `Expected ${JSON.stringify(tc.expected)}, got ${JSON.stringify(actual)}`,
    };
  } catch (err) {
    return {
      passed: false,
      threw: true,
      elapsedMs: performance.now() - start,
      detail: `Sandbox execution error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function evaluateBehaviouralBenchmark(input: {
  filePath: string;
  originalCode: string;
  proposedCode: string;
  testCases?: BehaviouralTestCase[];
}): BehaviouralBenchmarkResult {
  const { filePath, originalCode, proposedCode, testCases = [] } = input;
  const checks: BehaviouralCheckOutcome[] = [];

  // 1. Structural invariant baseline vs candidate (always executed)
  const baseStruct = evaluateCodeBaselineChecks(originalCode, filePath);
  const candStruct = evaluateCodeBaselineChecks(proposedCode, filePath);
  const candByName = new Map(candStruct.map((c) => [c.name, c]));

  let structRegressions = 0;
  let candStructPassed = 0;
  let baseStructPassed = 0;
  for (const bc of baseStruct) {
    const cc = candByName.get(bc.name);
    const bp = bc.status === 'pass';
    const cp = cc ? cc.status === 'pass' : false;
    if (bp) baseStructPassed += 1;
    if (cp) candStructPassed += 1;
    if (bp && !cp) structRegressions += 1;
    checks.push({
      name: `invariant:${bc.name}`,
      baselinePassed: bp,
      candidatePassed: cp,
      baselineDetail: bc.detail,
      candidateDetail: cc?.detail || 'Missing check',
      baselineMs: 0,
      candidateMs: 0,
    });
  }

  // If no functional test cases are provided, we can only prove structural validation (never "improved").
  if (testCases.length === 0) {
    const baseRate = baseStruct.length > 0 ? baseStructPassed / baseStruct.length : 1;
    const candRate = baseStruct.length > 0 ? candStructPassed / baseStruct.length : 1;
    const status: MutationValidationStatus =
      structRegressions > 0 ? 'regressed' : 'structurally-validated';
    return {
      functionalPassRate: Number(candRate.toFixed(4)),
      baselinePassRate: Number(baseRate.toFixed(4)),
      regressionCount: structRegressions,
      baselineExecutionMs: 0,
      executionTimeMs: 0,
      memoryDeltaBytes: 0,
      errorRate: 0,
      baselineErrorRate: 0,
      testCaseCount: 0,
      improved: false,
      validationStatus: status,
      summary:
        structRegressions > 0
          ? `Structural regression detected (${structRegressions} check(s) regressed); no behavioural tests run.`
          : `Structurally validated (${candStructPassed}/${baseStruct.length} invariants); no behavioural benchmark tests provided so improvement is unverified.`,
      checks,
    };
  }

  // 2. Compile identical JS/TS modules and run identical test cases in isolated VM sandboxes
  const baseCompiled = compileToCjs(originalCode, filePath);
  const candCompiled = compileToCjs(proposedCode, filePath);

  const memBefore = process.memoryUsage().heapUsed;
  let basePassed = 0;
  let candPassed = 0;
  let baseErrors = 0;
  let candErrors = 0;
  let baseTotalMs = 0;
  let candTotalMs = 0;
  let funcRegressions = 0;

  for (const tc of testCases) {
    const bRes = baseCompiled.ok
      ? runSingleCaseInSandbox(baseCompiled.code, tc)
      : { passed: false, threw: true, elapsedMs: 0, detail: `Compile error: ${baseCompiled.error}` };
    const cRes = candCompiled.ok
      ? runSingleCaseInSandbox(candCompiled.code, tc)
      : { passed: false, threw: true, elapsedMs: 0, detail: `Compile error: ${candCompiled.error}` };

    if (bRes.passed) basePassed += 1;
    if (cRes.passed) candPassed += 1;
    if (bRes.threw) baseErrors += 1;
    if (cRes.threw) candErrors += 1;
    baseTotalMs += bRes.elapsedMs;
    candTotalMs += cRes.elapsedMs;
    if (bRes.passed && !cRes.passed) funcRegressions += 1;

    checks.push({
      name: `behaviour:${tc.name}`,
      baselinePassed: bRes.passed,
      candidatePassed: cRes.passed,
      baselineDetail: bRes.detail,
      candidateDetail: cRes.detail,
      baselineMs: Number(bRes.elapsedMs.toFixed(4)),
      candidateMs: Number(cRes.elapsedMs.toFixed(4)),
    });
  }
  const memoryDeltaBytes = process.memoryUsage().heapUsed - memBefore;

  const totalRegressions = structRegressions + funcRegressions;
  const baselinePassRate = basePassed / testCases.length;
  const functionalPassRate = candPassed / testCases.length;
  const baselineErrorRate = baseErrors / testCases.length;
  const errorRate = candErrors / testCases.length;

  const correctnessImproved = functionalPassRate > baselinePassRate;
  const runtimeImproved =
    functionalPassRate === baselinePassRate &&
    candPassed === testCases.length &&
    baseTotalMs > 0.05 &&
    candTotalMs < baseTotalMs * 0.9;
  const improved = totalRegressions === 0 && (correctnessImproved || runtimeImproved);

  const validationStatus: MutationValidationStatus =
    totalRegressions > 0
      ? 'regressed'
      : improved
        ? 'improved'
        : 'behaviourally-validated';

  const summary =
    totalRegressions > 0
      ? `Rejected improvement: ${totalRegressions} regression(s) (baseline ${(baselinePassRate * 100).toFixed(0)}% -> candidate ${(functionalPassRate * 100).toFixed(0)}%).`
      : improved
        ? `Improvement demonstrated: pass rate ${(baselinePassRate * 100).toFixed(0)}% -> ${(functionalPassRate * 100).toFixed(0)}%, time ${baseTotalMs.toFixed(3)}ms -> ${candTotalMs.toFixed(3)}ms (0 regressions).`
        : `Behaviourally validated: pass rate ${(functionalPassRate * 100).toFixed(0)}% (0 regressions), no measurable gain over baseline.`;

  return {
    functionalPassRate: Number(functionalPassRate.toFixed(4)),
    baselinePassRate: Number(baselinePassRate.toFixed(4)),
    regressionCount: totalRegressions,
    baselineExecutionMs: Number(baseTotalMs.toFixed(4)),
    executionTimeMs: Number(candTotalMs.toFixed(4)),
    memoryDeltaBytes,
    errorRate: Number(errorRate.toFixed(4)),
    baselineErrorRate: Number(baselineErrorRate.toFixed(4)),
    testCaseCount: testCases.length,
    improved,
    validationStatus,
    summary,
    checks,
  };
}
