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

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import url from 'url';
import util from 'util';
import vm from 'vm';
import { performance } from 'perf_hooks';
import ts from 'typescript';
import type {
  BehaviouralBenchmarkResult,
  BehaviouralCheckOutcome,
  MutationValidationStatus,
} from '../types';
import { evaluateCodeBaselineChecks } from './evaluation-report';
import { evaluateCognitiveDelta } from './cognitive-evaluator';

export interface BehaviouralTestCase {
  name: string;
  exportName: string;
  args: unknown[];
  expected?: unknown;
  expectThrows?: boolean;
  iterations?: number;
}

const SANDBOX_TIMEOUT_MS = 350;

const SAFE_SANDBOX_BUILTINS = new Set([
  'path',
  'node:path',
  'crypto',
  'node:crypto',
  'url',
  'node:url',
  'util',
  'node:util',
  'perf_hooks',
  'node:perf_hooks',
  'os',
  'node:os',
  'fs',
  'node:fs',
  'typescript',
]);

const SENSITIVE_SANDBOX_PATH_RE = /(?:^|\/)(?:\.env(?:\.|$)|\.git(?:\/|$)|prisma\/.*\.db$|token-vault)/i;

function isLocalModuleSpecifier(specifier: string): boolean {
  return specifier.startsWith('@/') || specifier.startsWith('./') || specifier.startsWith('../');
}

/**
 * Checks whether a TS/JS module's runtime imports can execute safely inside the local behavioural VM sandbox.
 * Type-only imports vanish during compilation and are ignored; local `@/`, `./`, `../` and safe pure built-ins are supported.
 */
export function checkBehaviouralSandboxEligibility(code: string): {
  eligible: boolean;
  unsupportedImports: string[];
} {
  const sf = ts.createSourceFile('probe.ts', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const unsupported = new Set<string>();

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      if (stmt.importClause?.isTypeOnly) continue;
      const spec = stmt.moduleSpecifier.text;
      if (
        spec === '@/lib/db' ||
        spec === '@/lib/token-vault' ||
        spec.startsWith('@/app/') ||
        (!isLocalModuleSpecifier(spec) && !SAFE_SANDBOX_BUILTINS.has(spec))
      ) {
        unsupported.add(spec);
      }
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      !stmt.isTypeOnly
    ) {
      const spec = stmt.moduleSpecifier.text;
      if (!isLocalModuleSpecifier(spec) && !SAFE_SANDBOX_BUILTINS.has(spec)) {
        unsupported.add(spec);
      }
    }
  }

  return {
    eligible: unsupported.size === 0,
    unsupportedImports: [...unsupported],
  };
}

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

function createReadOnlySandboxFs(rootResolved: string | null) {
  const tmpResolved = path.resolve(os.tmpdir());
  const assertSafeReadPath = (rawPath: fs.PathLike): string => {
    const target = path.resolve(String(rawPath));
    const norm = target.replace(/\\/g, '/');
    if (SENSITIVE_SANDBOX_PATH_RE.test(norm)) {
      throw new Error('Sandbox: reading sensitive credential or database files is blocked.');
    }
    const inRoot = Boolean(rootResolved && (target === rootResolved || target.startsWith(rootResolved + path.sep)));
    const inTmp = target === tmpResolved || target.startsWith(tmpResolved + path.sep);
    if (!inRoot && !inTmp) {
      throw new Error('Sandbox: reading files outside workspace or tmpdir is blocked.');
    }
    return target;
  };
  const blockWrite = () => {
    throw new Error('Sandbox: filesystem write operations are blocked in behavioural evaluator.');
  };

  const sandboxFs = {
    existsSync: (p: fs.PathLike) => {
      try {
        return fs.existsSync(assertSafeReadPath(p));
      } catch {
        return false;
      }
    },
    readFileSync: (p: fs.PathLike, options?: Parameters<typeof fs.readFileSync>[1]) =>
      fs.readFileSync(assertSafeReadPath(p), options),
    statSync: (p: fs.PathLike) => fs.statSync(assertSafeReadPath(p)),
    lstatSync: (p: fs.PathLike) => fs.lstatSync(assertSafeReadPath(p)),
    readdirSync: (p: fs.PathLike, options?: Parameters<typeof fs.readdirSync>[1]) =>
      fs.readdirSync(assertSafeReadPath(p), options as never),
    writeFileSync: blockWrite,
    appendFileSync: blockWrite,
    renameSync: blockWrite,
    unlinkSync: blockWrite,
    rmSync: blockWrite,
    rmdirSync: blockWrite,
    mkdirSync: blockWrite,
    copyFileSync: blockWrite,
  };
  return { ...sandboxFs, default: sandboxFs };
}

function normalizeRelPosix(filePath: string): string {
  return filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function resolveProjectModuleRelPath(
  rootResolved: string,
  callerRelPath: string,
  specifier: string
): string | null {
  let baseRel: string | null = null;
  if (specifier.startsWith('@/')) {
    baseRel = `src/${specifier.slice(2)}`;
  } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const callerDir = path.posix.dirname(normalizeRelPosix(callerRelPath));
    baseRel = path.posix.normalize(path.posix.join(callerDir, specifier));
  }
  if (!baseRel) return null;

  const cleanBase = baseRel.replace(/\/+$/, '');
  const tryExts = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js'];
  for (const suffix of tryExts) {
    const candidateRel = `${cleanBase}${suffix}`;
    const abs = path.resolve(rootResolved, candidateRel);
    if (!abs.startsWith(rootResolved + path.sep)) continue;
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        return candidateRel;
      }
    } catch {
      // Ignore stat failures
    }
  }
  return null;
}

function createSandboxContextEnvironment(
  moduleObj: { exports: Record<string, unknown> },
  sandboxRequire: (specifier: string) => unknown
) {
  const noopConsole = {
    log: () => {},
    warn: () => {},
    error: () => {},
    info: () => {},
    debug: () => {},
  };
  const safeProcess = {
    env: Object.freeze({}),
    platform: process.platform,
    version: process.version,
    pid: process.pid,
    cwd: () => '/sandbox',
  };
  return {
    module: moduleObj,
    exports: moduleObj.exports,
    require: sandboxRequire,
    console: noopConsole,
    process: safeProcess,
    Buffer,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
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
    WeakMap,
    WeakSet,
    Error,
    TypeError,
    RangeError,
    SyntaxError,
    Promise,
  };
}

interface SandboxModuleRunner {
  entryExports: Record<string, unknown>;
}

function executeModuleGraphInSandbox(params: {
  entryFilePath: string;
  entryCompiledCode: string;
  projectRoot?: string;
  depCompileCache: Map<string, { ok: boolean; code: string; error?: string }>;
}): SandboxModuleRunner {
  const normalizedEntry = normalizeRelPosix(params.entryFilePath);
  const rootResolved = params.projectRoot ? path.resolve(params.projectRoot) : null;
  const loadedModules = new Map<string, { exports: Record<string, unknown> }>();
  const readOnlyFs = createReadOnlySandboxFs(rootResolved);

  const makeRequireForFile = (callerRelPath: string) => {
    return (specifier: string): unknown => {
      if (specifier === 'path' || specifier === 'node:path') return { ...path, default: path };
      if (specifier === 'crypto' || specifier === 'node:crypto') return { ...crypto, default: crypto };
      if (specifier === 'url' || specifier === 'node:url') return { ...url, default: url };
      if (specifier === 'util' || specifier === 'node:util') return { ...util, default: util };
      if (specifier === 'perf_hooks' || specifier === 'node:perf_hooks') return { performance };
      if (specifier === 'os' || specifier === 'node:os') return { ...os, default: os };
      if (specifier === 'fs' || specifier === 'node:fs') return readOnlyFs;
      if (specifier === 'typescript') return Object.assign(ts, { default: ts });

      if (!isLocalModuleSpecifier(specifier)) {
        throw new Error(`Sandbox: module "${specifier}" is not permitted in pure behavioural sandbox`);
      }
      if (specifier === '@/lib/db' || specifier === '@/lib/token-vault' || specifier.startsWith('@/app/')) {
        throw new Error(`Sandbox: stateful/server module "${specifier}" is excluded from pure behavioural sandbox`);
      }
      if (!rootResolved) {
        throw new Error(`Sandbox: cannot resolve local module "${specifier}" without projectRoot`);
      }

      const resolvedRel = resolveProjectModuleRelPath(rootResolved, callerRelPath, specifier);
      if (!resolvedRel) {
        throw new Error(`Sandbox: cannot find local module "${specifier}" from "${callerRelPath}"`);
      }
      if (loadedModules.has(resolvedRel)) {
        return loadedModules.get(resolvedRel)!.exports;
      }

      const depModule = { exports: {} as Record<string, unknown> };
      loadedModules.set(resolvedRel, depModule);

      let compiledCode = '';
      if (resolvedRel === normalizedEntry) {
        compiledCode = params.entryCompiledCode;
      } else {
        let cached = params.depCompileCache.get(resolvedRel);
        if (!cached) {
          const absDep = path.resolve(rootResolved, resolvedRel);
          const rawDep = fs.readFileSync(absDep, 'utf8');
          cached = compileToCjs(rawDep, resolvedRel);
          params.depCompileCache.set(resolvedRel, cached);
        }
        if (!cached.ok) {
          throw new Error(`Sandbox compile error in "${resolvedRel}": ${cached.error}`);
        }
        compiledCode = cached.code;
      }

      const childCtx = vm.createContext(
        createSandboxContextEnvironment(depModule, makeRequireForFile(resolvedRel)),
        { codeGeneration: { strings: false, wasm: false } }
      );
      vm.runInContext(compiledCode, childCtx, {
        filename: resolvedRel,
        timeout: SANDBOX_TIMEOUT_MS,
      });
      return depModule.exports;
    };
  };

  const entryModule = { exports: {} as Record<string, unknown> };
  loadedModules.set(normalizedEntry, entryModule);
  const entryCtx = vm.createContext(
    createSandboxContextEnvironment(entryModule, makeRequireForFile(normalizedEntry)),
    { codeGeneration: { strings: false, wasm: false } }
  );
  vm.runInContext(params.entryCompiledCode, entryCtx, {
    filename: normalizedEntry,
    timeout: SANDBOX_TIMEOUT_MS,
  });

  return { entryExports: entryModule.exports };
}

function runSingleCaseInSandbox(
  compiledCode: string,
  tc: BehaviouralTestCase,
  options: {
    filePath: string;
    projectRoot?: string;
    depCompileCache: Map<string, { ok: boolean; code: string; error?: string }>;
  }
): { passed: boolean; threw: boolean; elapsedMs: number; detail: string } {
  const start = performance.now();
  try {
    const { entryExports } = executeModuleGraphInSandbox({
      entryFilePath: options.filePath,
      entryCompiledCode: compiledCode,
      projectRoot: options.projectRoot,
      depCompileCache: options.depCompileCache,
    });
    const fn = entryExports[tc.exportName];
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
    if (actual && typeof (actual as Promise<unknown>).then === 'function') {
      return {
        passed: false,
        threw: true,
        elapsedMs,
        detail: `Async/Promise return values require synchronous pure test targets`,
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
  projectRoot?: string;
}): BehaviouralBenchmarkResult {
  const { filePath, originalCode, proposedCode, testCases = [], projectRoot } = input;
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

  const isJsTs = /\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(filePath);
  const cognitiveEval = isJsTs
    ? evaluateCognitiveDelta(filePath, originalCode, proposedCode)
    : null;

  // If no functional test cases are provided, we can only prove structural + AST validation (never functionally "improved").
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
          : `Structurally validated (${candStructPassed}/${baseStruct.length} invariants); ${cognitiveEval ? cognitiveEval.metrics.summary : 'no behavioural benchmark tests provided.'}`,
      ...(cognitiveEval ? { cognitiveDelta: cognitiveEval.metrics } : {}),
      checks,
    };
  }

  // 2. Compile identical JS/TS modules and run identical test cases in isolated VM sandboxes
  const baseCompiled = compileToCjs(originalCode, filePath);
  const candCompiled = compileToCjs(proposedCode, filePath);
  const depCompileCache = new Map<string, { ok: boolean; code: string; error?: string }>();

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
      ? runSingleCaseInSandbox(baseCompiled.code, tc, {
          filePath,
          projectRoot,
          depCompileCache,
        })
      : { passed: false, threw: true, elapsedMs: 0, detail: `Compile error: ${baseCompiled.error}` };
    const cRes = candCompiled.ok
      ? runSingleCaseInSandbox(candCompiled.code, tc, {
          filePath,
          projectRoot,
          depCompileCache,
        })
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
  const cognitiveImproved = Boolean(
    cognitiveEval?.metrics.improved &&
    candPassed === testCases.length &&
    proposedCode.trim() !== originalCode.trim()
  );
  const improved =
    totalRegressions === 0 && (correctnessImproved || runtimeImproved || cognitiveImproved);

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
        ? `Improvement demonstrated: pass rate ${(baselinePassRate * 100).toFixed(0)}% -> ${(functionalPassRate * 100).toFixed(0)}%, time ${baseTotalMs.toFixed(3)}ms -> ${candTotalMs.toFixed(3)}ms${cognitiveImproved && !correctnessImproved && !runtimeImproved ? `, ${cognitiveEval?.metrics.summary}` : ' (0 regressions).'}`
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
    ...(cognitiveEval ? { cognitiveDelta: cognitiveEval.metrics } : {}),
    checks,
  };
}
