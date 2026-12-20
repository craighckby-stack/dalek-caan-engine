/**
 * AST & Behavioural Cognitive Delta Evaluator
 * Measures verifiable structural, robustness, and cognitive complexity improvements
 * between baseline and proposed TypeScript/JavaScript modules (including TSX React UIs)
 * and flags newly inserted unused local symbols ("code inserted, unused").
 */

import ts from 'typescript';
import { analyzeAstComplexity, type AstComplexityReport } from '../dalek-brain';
import { stripCommentsPreservingStrings } from './mutation-guard';
import type { CognitiveDeltaMetrics } from '../types';

export interface CognitiveCheckTransition {
  name: string;
  category: string;
  baselineStatus: 'pass' | 'fail' | 'warn';
  proposedStatus: 'pass' | 'fail' | 'warn';
  detail: string;
}

export interface CognitiveDeltaEvaluation {
  metrics: CognitiveDeltaMetrics;
  checks: CognitiveCheckTransition[];
}

function isJsTsFile(filePath: string): boolean {
  return /\.(?:ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(filePath);
}

function getScriptKind(filePath: string): ts.ScriptKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function hasExportModifier(node: ts.Node): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function collectTopLevelUnexportedSymbols(sf: ts.SourceFile): {
  declared: Set<string>;
  identifierCounts: Map<string, number>;
} {
  const declared = new Set<string>();
  const identifierCounts = new Map<string, number>();

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && stmt.importClause) {
      if (stmt.importClause.isTypeOnly) continue;
      if (stmt.importClause.name) {
        declared.add(stmt.importClause.name.text);
      }
      const bindings = stmt.importClause.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          if (!el.isTypeOnly) declared.add(el.name.text);
        }
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        declared.add(bindings.name.text);
      }
      continue;
    }

    if (hasExportModifier(stmt)) continue;

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      declared.add(stmt.name.text);
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      declared.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          declared.add(decl.name.text);
        }
      }
    }
  }

  function visit(node: ts.Node) {
    if (ts.isIdentifier(node)) {
      identifierCounts.set(node.text, (identifierCounts.get(node.text) || 0) + 1);
    } else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (ts.isIdentifier(node.tagName)) {
        // Already counted via child visit, skip double counting
      }
    }
    ts.forEachChild(node, visit);
  }
  ts.forEachChild(sf, visit);

  return { declared, identifierCounts };
}

/**
 * Detects newly introduced unexported top-level functions/variables/imports with zero usages
 * or unreachable `Date.now() < 0` / `if (false)` dead branches.
 */
export function detectNewlyInsertedUnusedSymbols(
  filePath: string,
  originalCode: string,
  proposedCode: string
): string[] {
  const unused: string[] = [];
  const origClean = stripCommentsPreservingStrings(originalCode);
  const propClean = stripCommentsPreservingStrings(proposedCode);

  if (/\bDate\.now\(\)\s*<\s*0\b/.test(propClean) && !/\bDate\.now\(\)\s*<\s*0\b/.test(origClean)) {
    unused.push('dead-branch:Date.now()<0');
  }
  if (/\bif\s*\(\s*false\s*\)/.test(propClean) && !/\bif\s*\(\s*false\s*\)/.test(origClean)) {
    unused.push('dead-branch:if(false)');
  }

  if (!isJsTsFile(filePath)) return unused;

  const origSf = ts.createSourceFile(filePath, originalCode, ts.ScriptTarget.Latest, true, getScriptKind(filePath));
  const propSf = ts.createSourceFile(filePath, proposedCode, ts.ScriptTarget.Latest, true, getScriptKind(filePath));

  const origSyms = collectTopLevelUnexportedSymbols(origSf);
  const propSyms = collectTopLevelUnexportedSymbols(propSf);

  for (const sym of propSyms.declared) {
    if (sym === 'React') continue;
    const wasUnusedBefore = origSyms.declared.has(sym) && (origSyms.identifierCounts.get(sym) || 0) <= 1;
    if (wasUnusedBefore) continue;
    // Count 1 = declaration only; >=2 means at least one actual reference exists in file.
    if ((propSyms.identifierCounts.get(sym) || 0) <= 1) {
      unused.push(sym);
    }
  }

  return unused;
}

function countSmells(code: string): {
  emptyCatches: number;
  explicitAny: number;
  debugLogs: number;
  uncleanedIntervals: number;
  uncleanedListeners: number;
} {
  const clean = stripCommentsPreservingStrings(code);
  const emptyCatches = (clean.match(/\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/g) || []).length;
  const explicitAny = (clean.match(/(?::\s*any\b|\bas\s+any\b|<any>)/g) || []).length;
  const debugLogs = (clean.match(/\bconsole\.(?:log|debug|info)\s*\(/g) || []).length;
  const setIntervals = (clean.match(/\bsetInterval\s*\(/g) || []).length;
  const clearIntervals = (clean.match(/\bclearInterval\s*\(/g) || []).length;
  const adds = (clean.match(/\.addEventListener\s*\(/g) || []).length;
  const removes = (clean.match(/\.removeEventListener\s*\(/g) || []).length;

  return {
    emptyCatches,
    explicitAny,
    debugLogs,
    uncleanedIntervals: Math.max(0, setIntervals - clearIntervals),
    uncleanedListeners: Math.max(0, adds - removes),
  };
}

function computeCognitiveHealthScore(
  ast: AstComplexityReport,
  smells: ReturnType<typeof countSmells>,
  unusedLocalCount: number
): number {
  let score = 60;
  score += Math.round(ast.typeCoverageRatio * 20);
  const totalAsyncUnits = ast.functionMetrics.filter((f) => f.isAsync && f.cyclomaticComplexity >= 2);
  const guardedAsyncUnits = totalAsyncUnits.filter((f) => f.hasTryCatch).length;
  if (totalAsyncUnits.length > 0) {
    score += Math.round((guardedAsyncUnits / totalAsyncUnits.length) * 15);
  } else {
    score += 10;
  }

  if (ast.maxNestingDepth > 4) score -= Math.min(18, (ast.maxNestingDepth - 4) * 5);
  if (ast.maxFunctionComplexity > 12) score -= Math.min(18, (ast.maxFunctionComplexity - 12) * 2);
  score -= Math.min(15, smells.emptyCatches * 6);
  score -= Math.min(12, smells.explicitAny * 3);
  score -= Math.min(10, smells.debugLogs * 2);
  score -= Math.min(10, (smells.uncleanedIntervals + smells.uncleanedListeners) * 5);
  score -= Math.min(15, unusedLocalCount * 5);

  return Math.max(0, Math.min(100, Math.round(score)));
}

export function evaluateCognitiveDelta(
  filePath: string,
  originalCode: string,
  proposedCode: string
): CognitiveDeltaEvaluation {
  const beforeAst = analyzeAstComplexity(filePath, originalCode);
  const afterAst = analyzeAstComplexity(filePath, proposedCode);
  const beforeSmells = countSmells(originalCode);
  const afterSmells = countSmells(proposedCode);
  const unusedInserted = detectNewlyInsertedUnusedSymbols(filePath, originalCode, proposedCode);

  const complexityDelta = beforeAst.moduleCyclomaticComplexity - afterAst.moduleCyclomaticComplexity;
  const maxFunctionComplexityDelta = beforeAst.maxFunctionComplexity - afterAst.maxFunctionComplexity;
  const nestingDepthDelta = beforeAst.maxNestingDepth - afterAst.maxNestingDepth;
  const typeCoverageDelta = Number((afterAst.typeCoverageRatio - beforeAst.typeCoverageRatio).toFixed(4));

  const beforeGuardedAsync = beforeAst.functionMetrics.filter((f) => f.isAsync && f.hasTryCatch).length;
  const afterGuardedAsync = afterAst.functionMetrics.filter((f) => f.isAsync && f.hasTryCatch).length;
  const asyncErrorBoundaryGain = afterGuardedAsync - beforeGuardedAsync;

  const beforeSmellTotal =
    beforeSmells.emptyCatches +
    beforeSmells.explicitAny +
    beforeSmells.debugLogs +
    beforeSmells.uncleanedIntervals +
    beforeSmells.uncleanedListeners;
  const afterSmellTotal =
    afterSmells.emptyCatches +
    afterSmells.explicitAny +
    afterSmells.debugLogs +
    afterSmells.uncleanedIntervals +
    afterSmells.uncleanedListeners;

  const smellsFixed = Math.max(0, beforeSmellTotal - afterSmellTotal);
  const smellsIntroduced = Math.max(0, afterSmellTotal - beforeSmellTotal);

  const cognitiveScoreBefore = computeCognitiveHealthScore(beforeAst, beforeSmells, 0);
  const cognitiveScoreAfter = computeCognitiveHealthScore(afterAst, afterSmells, unusedInserted.length);
  const scoreDelta = cognitiveScoreAfter - cognitiveScoreBefore;

  const checks: CognitiveCheckTransition[] = [];

  if (isJsTsFile(filePath)) {
    checks.push({
      name: 'cognitive:no-unused-inserted',
      category: 'RESOURCE_EFFICIENCY',
      baselineStatus: 'pass',
      proposedStatus: unusedInserted.length === 0 ? 'pass' : 'warn',
      detail:
        unusedInserted.length === 0
          ? 'All newly inserted symbols are actively referenced'
          : `Unused code inserted: ${unusedInserted.slice(0, 4).join(', ')}`,
    });

    if (beforeAst.functionCount > 0 || afterAst.functionCount > 0) {
      checks.push({
        name: 'cognitive:type-coverage',
        category: 'COGNITIVE_QUALITY',
        baselineStatus: beforeAst.typeCoverageRatio >= 0.7 ? 'pass' : 'warn',
        proposedStatus: afterAst.typeCoverageRatio >= 0.7 || typeCoverageDelta >= 0.05 ? 'pass' : 'warn',
        detail: `Type coverage ${Math.round(beforeAst.typeCoverageRatio * 100)}% -> ${Math.round(afterAst.typeCoverageRatio * 100)}%`,
      });

      checks.push({
        name: 'cognitive:complexity-control',
        category: 'COGNITIVE_QUALITY',
        baselineStatus: beforeAst.maxFunctionComplexity <= 12 && beforeAst.maxNestingDepth <= 4 ? 'pass' : 'warn',
        proposedStatus:
          afterAst.maxFunctionComplexity <= 12 && afterAst.maxNestingDepth <= 4
            ? 'pass'
            : complexityDelta > 0 || nestingDepthDelta > 0
              ? 'pass'
              : 'warn',
        detail: `CC ${beforeAst.moduleCyclomaticComplexity} -> ${afterAst.moduleCyclomaticComplexity}, maxDepth ${beforeAst.maxNestingDepth} -> ${afterAst.maxNestingDepth}`,
      });
    }

    if (beforeSmells.explicitAny > 0 || afterSmells.explicitAny > 0) {
      checks.push({
        name: 'cognitive:strict-typing',
        category: 'COGNITIVE_QUALITY',
        baselineStatus: beforeSmells.explicitAny === 0 ? 'pass' : 'warn',
        proposedStatus: afterSmells.explicitAny === 0 || afterSmells.explicitAny < beforeSmells.explicitAny ? 'pass' : 'warn',
        detail: `Explicit any count ${beforeSmells.explicitAny} -> ${afterSmells.explicitAny}`,
      });
    }

    if (beforeSmells.uncleanedIntervals > 0 || beforeSmells.uncleanedListeners > 0 || afterSmells.uncleanedIntervals > 0 || afterSmells.uncleanedListeners > 0) {
      const beforeLeaks = beforeSmells.uncleanedIntervals + beforeSmells.uncleanedListeners;
      const afterLeaks = afterSmells.uncleanedIntervals + afterSmells.uncleanedListeners;
      checks.push({
        name: 'cognitive:resource-cleanup',
        category: 'RESOURCE_EFFICIENCY',
        baselineStatus: beforeLeaks === 0 ? 'pass' : 'warn',
        proposedStatus: afterLeaks === 0 ? 'pass' : 'warn',
        detail: `Uncleaned timer/listener leaks ${beforeLeaks} -> ${afterLeaks}`,
      });
    }
  }

  const changedCode = proposedCode.trim() !== originalCode.trim();
  const hasRealGain =
    scoreDelta > 0 ||
    complexityDelta > 0 ||
    maxFunctionComplexityDelta > 0 ||
    nestingDepthDelta > 0 ||
    typeCoverageDelta >= 0.05 ||
    asyncErrorBoundaryGain > 0 ||
    smellsFixed > 0;

  const improved =
    changedCode &&
    unusedInserted.length === 0 &&
    smellsIntroduced === 0 &&
    hasRealGain;

  const summary = improved
    ? `Cognitive score ${cognitiveScoreBefore} -> ${cognitiveScoreAfter} (${scoreDelta >= 0 ? '+' : ''}${scoreDelta}): CC ${beforeAst.moduleCyclomaticComplexity} -> ${afterAst.moduleCyclomaticComplexity}, smells fixed=${smellsFixed}, unused inserted=0.`
    : unusedInserted.length > 0
      ? `Detected ${unusedInserted.length} unused inserted symbol(s) (${unusedInserted.slice(0, 3).join(', ')}); cognitive improvement blocked.`
      : `Cognitive score ${cognitiveScoreBefore} -> ${cognitiveScoreAfter} (delta ${scoreDelta}); no measurable AST/safety improvement yet.`;

  return {
    metrics: {
      complexityDelta,
      maxFunctionComplexityDelta,
      nestingDepthDelta,
      typeCoverageDelta,
      asyncErrorBoundaryGain,
      smellsFixed,
      smellsIntroduced,
      unusedSymbolsInserted: unusedInserted,
      cognitiveScoreBefore,
      cognitiveScoreAfter,
      scoreDelta,
      improved,
      summary,
    },
    checks,
  };
}
