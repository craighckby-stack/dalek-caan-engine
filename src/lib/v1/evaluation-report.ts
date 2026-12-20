/**
 * evaluation-report.ts — Structured report_v2 Evaluator & PASS_TO_PASS / FAIL_TO_PASS Regression Gate
 * Modeled after Darwin Gödel Machine's evaluation report schema:
 * compares baseline originalCode against proposedCode across deterministic invariant checks
 * to surface resolved improvements (FAIL_TO_PASS), preserved invariants (PASS_TO_PASS),
 * and regressions (PASS_TO_FAIL).
 */

import { stripCommentsPreservingStrings } from './mutation-guard';
import { runGateChain, type GateChainResult } from './gate-runner';
import { evaluateCognitiveDelta } from './cognitive-evaluator';
import type {
  DgmEvaluationReport,
  DgmRegressionSummary,
  DgmRegressionTestEntry,
  DgmTransitionType,
  V1GateSummary,
} from '../types';

export interface BaselineCheckResult {
  name: string;
  category: string;
  status: 'pass' | 'fail' | 'warn';
  detail: string;
}

function stripCommentsAndStringsForEval(code: string): string {
  return stripCommentsPreservingStrings(code)
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '""')
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''");
}

function isJsTsFile(filePath: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(filePath);
}

function isJsonFile(filePath: string): boolean {
  return /\.json$/i.test(filePath);
}

export function evaluateCodeBaselineChecks(
  code: string,
  filePath: string
): BaselineCheckResult[] {
  const checks: BaselineCheckResult[] = [];
  const trimmed = code.trim();

  // 1. Non-empty substantive content
  checks.push({
    name: 'integrity:non-empty',
    category: 'INTEGRITY',
    status: trimmed.length > 0 ? 'pass' : 'fail',
    detail: trimmed.length > 0 ? `${trimmed.length} chars present` : 'File content is empty',
  });

  // 2. JSON parse validity for JSON files, or structural bracket/brace/paren balance for code files
  if (isJsonFile(filePath)) {
    let jsonValid = false;
    let jsonErr = '';
    try {
      JSON.parse(code);
      jsonValid = true;
    } catch (e) {
      jsonErr = e instanceof Error ? e.message : 'Invalid JSON';
    }
    checks.push({
      name: 'syntax:balance',
      category: 'SYNTAX',
      status: jsonValid ? 'pass' : 'fail',
      detail: jsonValid ? 'Valid JSON structure' : `JSON parse error: ${jsonErr}`,
    });
  } else {
    const sanitized = stripCommentsAndStringsForEval(code);
    const openBraces = (sanitized.match(/\{/g) || []).length;
    const closeBraces = (sanitized.match(/\}/g) || []).length;
    const openParens = (sanitized.match(/\(/g) || []).length;
    const closeParens = (sanitized.match(/\)/g) || []).length;
    const openBrackets = (sanitized.match(/\[/g) || []).length;
    const closeBrackets = (sanitized.match(/\]/g) || []).length;
    const balanced =
      openBraces === closeBraces &&
      openParens === closeParens &&
      openBrackets === closeBrackets;
    checks.push({
      name: 'syntax:balance',
      category: 'SYNTAX',
      status: balanced ? 'pass' : 'fail',
      detail: balanced
        ? 'Balanced braces, parentheses, and brackets'
        : `Imbalance detected ({ ${openBraces}/${closeBraces}, ( ${openParens}/${closeParens}, [ ${openBrackets}/${closeBrackets})`,
    });
  }

  // 3. No hardcoded secrets
  const noComments = stripCommentsPreservingStrings(code);
  const secretPatterns = [
    /\bapi[_-]?key\s*[:=]\s*['"][^'"]{20,}['"]/gi,
    /\bpassword\s*[:=]\s*['"][^'"]{8,}['"]/gi,
    /\btoken\s*[:=]\s*['"][^'"]{20,}['"]/gi,
    /\bsecret\s*[:=]\s*['"][^'"]{8,}['"]/gi,
  ];
  let hardcodedSecretFound = false;
  for (const pattern of secretPatterns) {
    const matches = [...noComments.matchAll(pattern)];
    for (const m of matches) {
      const lineStart = noComments.lastIndexOf('\n', m.index ?? 0) + 1;
      const line = noComments.slice(lineStart, (m.index ?? 0) + m[0].length);
      if (
        !line.includes('interface') &&
        !line.includes('type ') &&
        !line.includes('placeholder') &&
        !line.includes('process.env') &&
        !line.includes('TODO')
      ) {
        hardcodedSecretFound = true;
        break;
      }
    }
    if (hardcodedSecretFound) break;
  }
  checks.push({
    name: 'security:secrets',
    category: 'SECURITY',
    status: hardcodedSecretFound ? 'fail' : 'pass',
    detail: hardcodedSecretFound ? 'Hardcoded secret literal detected' : 'No hardcoded secret literals',
  });

  if (isJsTsFile(filePath)) {
    const sanitized = stripCommentsAndStringsForEval(code);

    // 4. eval() security invariant
    const hasEval = /\beval\s*\(/.test(sanitized);
    checks.push({
      name: 'security:eval',
      category: 'SECURITY',
      status: hasEval ? 'fail' : 'pass',
      detail: hasEval ? 'Unsafe eval() invocation detected' : 'No eval() invocations',
    });

    // 5. Empty catch blocks invariant
    const emptyCatches = [...sanitized.matchAll(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g)].length;
    checks.push({
      name: 'stability:empty-catch',
      category: 'ERROR_HANDLING',
      status: emptyCatches > 0 ? 'warn' : 'pass',
      detail:
        emptyCatches > 0
          ? `${emptyCatches} empty catch block(s)`
          : 'No silent empty catch blocks',
    });

    // 6. Relative import depth invariant
    const imports = [...code.matchAll(/import\s+.*?from\s+['"](.+?)['"]/g)].map((m) => m[1]);
    const relativeImports = imports.filter((i) => i.startsWith('.'));
    const depth = filePath.split('/').filter(Boolean).length;
    const excessive = relativeImports.filter(
      (i) => (i.match(/\.\.\//g) || []).length > Math.max(0, depth - 1)
    );
    checks.push({
      name: 'imports:depth',
      category: 'IMPORTS',
      status: excessive.length > 0 ? 'fail' : 'pass',
      detail:
        excessive.length > 0
          ? `Relative import escapes root: ${excessive.join(', ')}`
          : 'Import depths valid',
    });

    // 7. Export contract invariant (routes/pages/duplicates)
    const declExports = [
      ...noComments.matchAll(
        /\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|type|interface|enum)\s+(\w+)/g
      ),
    ].map((m) => m[1]);
    const braceExports = [...noComments.matchAll(/\bexport\s+\{([^}]+)\}/g)].flatMap((m) =>
      m[1]
        .split(',')
        .map((part) => part.trim().split(/\s+as\s+/).pop()?.trim() || '')
        .filter((id) => /^\w+$/.test(id))
    );
    const hasDefaultExport = /\bexport\s+default\b/.test(noComments);
    const allExports = [...declExports, ...braceExports];
    const duplicates = allExports.filter((name, idx) => allExports.indexOf(name) !== idx);
    const needsRouteOrPageExport =
      (filePath.includes('page.tsx') || filePath.includes('route.ts') || filePath.includes('layout.tsx')) &&
      allExports.length + (hasDefaultExport && declExports.length === 0 ? 1 : 0) === 0;
    checks.push({
      name: 'exports:contract',
      category: 'EXPORTS',
      status: duplicates.length > 0 || needsRouteOrPageExport ? 'fail' : 'pass',
      detail:
        duplicates.length > 0
          ? `Duplicate export(s): ${[...new Set(duplicates)].join(', ')}`
          : needsRouteOrPageExport
            ? 'Missing required page/layout/route export'
            : 'Export contract valid',
    });
  }

  return checks;
}

export function classifyTransition(
  baselineStatus: 'pass' | 'fail' | 'warn',
  proposedStatus: 'pass' | 'fail' | 'warn'
): DgmTransitionType {
  if (proposedStatus === 'fail') {
    return baselineStatus === 'fail' ? 'FAIL_TO_FAIL' : 'PASS_TO_FAIL';
  }
  if (baselineStatus === 'fail' || (baselineStatus === 'warn' && proposedStatus === 'pass')) {
    return 'FAIL_TO_PASS';
  }
  return 'PASS_TO_PASS';
}

function isGateChainResultLike(
  gate: GateChainResult | V1GateSummary
): gate is GateChainResult {
  return 'astResult' in gate;
}

export function buildEvaluationReportV2(input: {
  filePath: string;
  originalCode: string;
  proposedCode: string;
  gateResult?: GateChainResult | V1GateSummary;
  policy?: 'self' | 'remote';
  bypassV1Gate?: boolean;
  nodeId?: string;
  parentId?: string;
  generation?: number;
  extraChecks?: Array<{
    name: string;
    category: string;
    baselineStatus: 'pass' | 'fail' | 'warn';
    proposedStatus: 'pass' | 'fail' | 'warn';
    detail?: string;
  }>;
}): DgmEvaluationReport {
  const baseline = evaluateCodeBaselineChecks(input.originalCode, input.filePath);
  const proposed = evaluateCodeBaselineChecks(input.proposedCode, input.filePath);

  const proposedByName = new Map<string, BaselineCheckResult>();
  for (const check of proposed) {
    proposedByName.set(check.name, check);
  }

  const gate =
    input.gateResult ||
    runGateChain({
      filePath: input.filePath,
      originalCode: input.originalCode,
      proposedCode: input.proposedCode,
      policy: input.policy || 'remote',
      bypass: input.bypassV1Gate === true,
    });

  const items: DgmRegressionTestEntry[] = [];

  for (const baseCheck of baseline) {
    const propCheck = proposedByName.get(baseCheck.name);
    if (!propCheck) continue;
    items.push({
      name: baseCheck.name,
      category: baseCheck.category,
      baselineStatus: baseCheck.status,
      proposedStatus: propCheck.status,
      transition: classifyTransition(baseCheck.status, propCheck.status),
      detail: propCheck.detail,
    });
  }

  // Add V1 deterministic gate-chain check comparing baseline -> proposed contract stability
  const droppedExports = isGateChainResultLike(gate)
    ? gate.astResult.droppedExports
    : gate.droppedExports || [];
  items.push({
    name: 'v1:gate-chain',
    category: 'V1_SAFETY',
    baselineStatus: 'pass',
    proposedStatus: gate.passed ? 'pass' : 'fail',
    transition: classifyTransition('pass', gate.passed ? 'pass' : 'fail'),
    detail: gate.passed
      ? `Gate score ${gate.overallScore}% (${gate.bypassed ? 'bypassed' : 'passed'})`
      : gate.reasons.slice(0, 2).join('; ') || 'Gate chain rejected proposal',
  });

  if (isJsTsFile(input.filePath)) {
    const contractPreserved = droppedExports.length === 0;
    items.push({
      name: 'v1:export-preservation',
      category: 'AST_CONTRACT',
      baselineStatus: 'pass',
      proposedStatus: contractPreserved ? 'pass' : 'fail',
      transition: classifyTransition('pass', contractPreserved ? 'pass' : 'fail'),
      detail: contractPreserved
        ? 'All exported symbols preserved'
        : `Dropped exports: ${droppedExports.join(', ')}`,
    });
  }

  const cognitiveEval = isJsTsFile(input.filePath)
    ? evaluateCognitiveDelta(input.filePath, input.originalCode, input.proposedCode)
    : null;

  if (cognitiveEval) {
    for (const check of cognitiveEval.checks) {
      items.push({
        name: check.name,
        category: check.category,
        baselineStatus: check.baselineStatus,
        proposedStatus: check.proposedStatus,
        transition: classifyTransition(check.baselineStatus, check.proposedStatus),
        detail: check.detail,
      });
    }
  }

  if (Array.isArray(input.extraChecks)) {
    for (const extra of input.extraChecks) {
      items.push({
        name: extra.name,
        category: extra.category,
        baselineStatus: extra.baselineStatus,
        proposedStatus: extra.proposedStatus,
        transition: classifyTransition(extra.baselineStatus, extra.proposedStatus),
        detail: extra.detail,
      });
    }
  }

  const passToPass = items.filter((i) => i.transition === 'PASS_TO_PASS').length;
  const failToPass = items.filter((i) => i.transition === 'FAIL_TO_PASS').length;
  const regressions = items.filter((i) => i.transition === 'PASS_TO_FAIL').length;
  const unchangedFail = items.filter((i) => i.transition === 'FAIL_TO_FAIL').length;
  const totalEvaluated = items.length;
  const regressionRate =
    totalEvaluated > 0 ? Number((regressions / totalEvaluated).toFixed(4)) : 0;

  const regressionSummary: DgmRegressionSummary = {
    passToPass,
    failToPass,
    regressions,
    unchangedFail,
    totalEvaluated,
    regressionRate,
    items,
  };

  const patchApplied =
    input.proposedCode.trim() !== input.originalCode.trim() &&
    input.proposedCode.trim().length > 0;
  const hasWarnings = items.some((i) => i.proposedStatus === 'warn') || gate.warnings.length > 0;
  const hasCriticalFail =
    regressions > 0 || !gate.passed || items.some((i) => i.proposedStatus === 'fail');

  const isResolved = patchApplied && regressions === 0 && gate.passed && !hasCriticalFail;
  const verdict: 'PASS' | 'WARN' | 'FAIL' = hasCriticalFail
    ? 'FAIL'
    : hasWarnings
      ? 'WARN'
      : 'PASS';

  const safetyFactor = Math.max(0, Math.min(1, gate.overallScore / 100));
  const preservedRatio =
    totalEvaluated > 0 ? (passToPass + failToPass) / totalEvaluated : 1;
  const fixBonus = failToPass > 0 ? Math.min(0.15, failToPass * 0.05) : 0;
  const regressionPenalty = regressions > 0 ? Math.min(0.75, regressions * 0.35) : 0;
  let rawScore = 0.5 * safetyFactor + 0.5 * preservedRatio + fixBonus - regressionPenalty;
  if (!patchApplied) {
    rawScore = Math.min(rawScore, 0.45);
  }
  const nodeScore = Number(Math.max(0, Math.min(1, rawScore)).toFixed(4));

  const summary =
    `report_v2 [${verdict}] ${input.filePath}: ` +
    `PASS_TO_PASS=${passToPass}, FAIL_TO_PASS=${failToPass}, ` +
    `REGRESSIONS=${regressions}, RESOLVED=${isResolved ? 'YES' : 'NO'}, ` +
    `NODE_SCORE=${nodeScore.toFixed(2)}`;

  return {
    schemaVersion: 'report_v2',
    evolutionController: 'DALEK_CAAN',
    targetFile: input.filePath,
    ...(input.nodeId ? { nodeId: input.nodeId } : {}),
    ...(input.parentId ? { parentId: input.parentId } : {}),
    ...(typeof input.generation === 'number' ? { generation: input.generation } : {}),
    patchApplied,
    isResolved,
    verdict,
    safetyScore: gate.overallScore,
    nodeScore,
    regressionSummary,
    ...(cognitiveEval ? { cognitiveDelta: cognitiveEval.metrics } : {}),
    summary,
    generatedAt: new Date().toISOString(),
  };
}
