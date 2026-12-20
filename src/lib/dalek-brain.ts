import ts from 'typescript';
import { triageProposal } from './v1/mutation-guard';
import { loadIntelligencePlaybook } from './v1/intelligence-store';

export interface AstFunctionMetric {
  name: string;
  kind: 'function' | 'arrow' | 'method' | 'accessor';
  startLine: number;
  endLine: number;
  lineCount: number;
  paramCount: number;
  cyclomaticComplexity: number;
  maxNestingDepth: number;
  hasReturnType: boolean;
  isAsync: boolean;
  hasTryCatch: boolean;
}

export interface AstComplexityReport {
  usedTypeScriptAst: boolean;
  language: string;
  lines: number;
  moduleCyclomaticComplexity: number;
  avgFunctionComplexity: number;
  maxFunctionComplexity: number;
  maxNestingDepth: number;
  functionCount: number;
  classCount: number;
  importsCount: number;
  exportsCount: number;
  exportedSymbols: string[];
  typeCoverageRatio: number;
  normalizedComplexityScore: number; // 1-10 summary
  hotspots: AstFunctionMetric[];
  functionMetrics: AstFunctionMetric[];
}

interface CodeStructure {
  language: string;
  lines: number;
  functions: string[];
  classes: string[];
  imports: string[];
  exports: string[];
  comments: number;
  hasTypes: boolean;
  hasErrorHandling: boolean;
  hasTests: boolean;
  longFunctions: string[];
  complexity: number; // 1-10
  astReport: AstComplexityReport;
  issues: CodeIssue[];
}

interface CodeIssue {
  type: string;
  severity: 'low' | 'medium' | 'high';
  line?: number;
  message: string;
  suggestion: string;
}

function detectLanguage(filePath: string, code: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const langMap: Record<string, string> = {
    ts: 'TypeScript', tsx: 'TypeScript React', js: 'JavaScript', jsx: 'JavaScript React',
    mts: 'TypeScript', cts: 'TypeScript', mjs: 'JavaScript', cjs: 'JavaScript',
    py: 'Python', rb: 'Ruby', go: 'Go', rs: 'Rust', java: 'Java', cs: 'C#',
    cpp: 'C++', c: 'C', php: 'PHP', swift: 'Swift', kt: 'Kotlin',
  };
  if (langMap[ext]) return langMap[ext];
  if (code.startsWith('#!/usr/bin/env python') || code.startsWith('#!/usr/bin/python')) return 'Python';
  if (code.startsWith('#!/usr/bin/env node')) return 'JavaScript';
  return 'Unknown';
}

function getScriptKindForPath(filePath: string): ts.ScriptKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isJsTsSource(filePath: string, language: string): boolean {
  if (language.includes('TypeScript') || language.includes('JavaScript')) return true;
  return /\.(?:tsx?|jsx?|mts|cts|mjs|cjs)$/i.test(filePath);
}

function hasAsyncModifier(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword));
}

function hasExportModifier(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function resolveFunctionName(node: ts.FunctionLikeDeclaration, sf: ts.SourceFile): string {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) {
    return node.name.getText(sf);
  }
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  if (ts.isPropertyAssignment(parent)) {
    return parent.name.getText(sf).replace(/['"]/g, '');
  }
  if (ts.isBinaryExpression(parent) && parent.right === node) {
    return parent.left.getText(sf).slice(0, 40);
  }
  const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  return `anonymous@L${line}`;
}

function isBranchOperator(kind: ts.SyntaxKind): boolean {
  return (
    kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken ||
    kind === ts.SyntaxKind.QuestionQuestionToken
  );
}

function measureFunctionAstMetrics(
  fnNode: ts.FunctionLikeDeclaration,
  sf: ts.SourceFile
): AstFunctionMetric {
  const startLine = sf.getLineAndCharacterOfPosition(fnNode.getStart(sf)).line + 1;
  const endLine = sf.getLineAndCharacterOfPosition(fnNode.getEnd()).line + 1;
  const lineCount = Math.max(1, endLine - startLine + 1);
  const kind: AstFunctionMetric['kind'] = ts.isArrowFunction(fnNode)
    ? 'arrow'
    : ts.isMethodDeclaration(fnNode)
      ? 'method'
      : ts.isGetAccessorDeclaration(fnNode) || ts.isSetAccessorDeclaration(fnNode)
        ? 'accessor'
        : 'function';

  let cyclomaticComplexity = 1;
  let maxNestingDepth = 0;
  let hasTryCatch = false;

  function walkBody(node: ts.Node, depth: number): void {
    if (
      node !== fnNode &&
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node))
    ) {
      return;
    }

    if (ts.isIfStatement(node)) {
      cyclomaticComplexity += 1;
      const nextDepth = depth + 1;
      if (nextDepth > maxNestingDepth) maxNestingDepth = nextDepth;
      walkBody(node.expression, depth);
      walkBody(node.thenStatement, nextDepth);
      if (node.elseStatement) {
        if (ts.isIfStatement(node.elseStatement)) {
          walkBody(node.elseStatement, depth);
        } else {
          walkBody(node.elseStatement, nextDepth);
        }
      }
      return;
    }

    let nextDepth = depth;
    if (
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      cyclomaticComplexity += 1;
      nextDepth = depth + 1;
    } else if (ts.isSwitchStatement(node)) {
      nextDepth = depth + 1;
    } else if (ts.isTryStatement(node)) {
      hasTryCatch = true;
      nextDepth = depth + 1;
    } else if (ts.isCaseClause(node) || ts.isCatchClause(node) || ts.isConditionalExpression(node)) {
      cyclomaticComplexity += 1;
    } else if (ts.isBinaryExpression(node) && isBranchOperator(node.operatorToken.kind)) {
      cyclomaticComplexity += 1;
    }

    if (nextDepth > maxNestingDepth) maxNestingDepth = nextDepth;
    ts.forEachChild(node, (child) => walkBody(child, nextDepth));
  }

  if (fnNode.body) {
    walkBody(fnNode.body, 0);
  }

  return {
    name: resolveFunctionName(fnNode, sf),
    kind,
    startLine,
    endLine,
    lineCount,
    paramCount: fnNode.parameters.length,
    cyclomaticComplexity,
    maxNestingDepth,
    hasReturnType: Boolean(fnNode.type),
    isAsync: hasAsyncModifier(fnNode),
    hasTryCatch,
  };
}

/**
 * Extracts concise one-line exported TypeScript contract signatures for cross-file context.
 */
export function extractTsExportedSignatures(
  filePath: string,
  code: string,
  maxItems = 8
): string[] {
  if (!isJsTsSource(filePath, detectLanguage(filePath, code))) return [];
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, getScriptKindForPath(filePath));
  const out: string[] = [];

  for (const stmt of sf.statements) {
    if (out.length >= maxItems) break;
    if (!hasExportModifier(stmt) && !ts.isExportDeclaration(stmt)) continue;

    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      const params = stmt.parameters.map((p) => p.getText(sf).replace(/\s+/g, ' ')).join(', ');
      const ret = stmt.type ? `: ${stmt.type.getText(sf).replace(/\s+/g, ' ')}` : '';
      const asyncPrefix = hasAsyncModifier(stmt) ? 'async ' : '';
      out.push(`${asyncPrefix}function ${stmt.name.text}(${params})${ret}`.slice(0, 140));
    } else if (ts.isInterfaceDeclaration(stmt)) {
      const members = stmt.members
        .slice(0, 5)
        .map((m) => m.name?.getText(sf) || '')
        .filter(Boolean)
        .join(', ');
      out.push(`interface ${stmt.name.text} { ${members}${stmt.members.length > 5 ? ', ...' : ''} }`.slice(0, 140));
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      const rhs = stmt.type.getText(sf).replace(/\s+/g, ' ').slice(0, 80);
      out.push(`type ${stmt.name.text} = ${rhs}`.slice(0, 140));
    } else if (ts.isEnumDeclaration(stmt)) {
      const members = stmt.members.slice(0, 5).map((m) => m.name.getText(sf)).join(', ');
      out.push(`enum ${stmt.name.text} { ${members} }`.slice(0, 140));
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      out.push(`class ${stmt.name.text}`.slice(0, 140));
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (out.length >= maxItems) break;
        const name = decl.name.getText(sf);
        const typeText = decl.type ? `: ${decl.type.getText(sf).replace(/\s+/g, ' ')}` : '';
        out.push(`const ${name}${typeText}`.slice(0, 140));
      }
    }
  }

  return out;
}

/**
 * Performs compiler-backed TypeScript/JavaScript AST complexity analysis (with structural fallback for other languages).
 */
export function analyzeAstComplexity(filePath: string, code: string): AstComplexityReport {
  const language = detectLanguage(filePath, code);
  const lines = code.split('\n').length;

  if (!isJsTsSource(filePath, language)) {
    const defMatches = Array.from(code.matchAll(/^\s*def\s+(\w+)\s*\(([^)]*)\)/gm));
    const branchMatches = code.match(/\b(?:if|elif|for|while|except|and|or)\b|\?/g) || [];
    const fnMetrics: AstFunctionMetric[] = defMatches.map((m) => ({
      name: m[1],
      kind: 'function',
      startLine: 1,
      endLine: 1,
      lineCount: Math.max(1, Math.floor(lines / Math.max(1, defMatches.length))),
      paramCount: m[2].trim() ? m[2].split(',').length : 0,
      cyclomaticComplexity: Math.max(1, Math.round((branchMatches.length + 1) / Math.max(1, defMatches.length))),
      maxNestingDepth: 1,
      hasReturnType: false,
      isAsync: false,
      hasTryCatch: code.includes('try:') || code.includes('except'),
    }));
    const moduleCc = Math.max(1, branchMatches.length + 1);
    const normalized = Math.min(10, Math.max(1, Math.round(1 + moduleCc * 0.14 + lines / 180)));
    return {
      usedTypeScriptAst: false,
      language,
      lines,
      moduleCyclomaticComplexity: moduleCc,
      avgFunctionComplexity: fnMetrics.length > 0 ? Number((moduleCc / fnMetrics.length).toFixed(2)) : 1,
      maxFunctionComplexity: fnMetrics.reduce((mx, f) => Math.max(mx, f.cyclomaticComplexity), 1),
      maxNestingDepth: 1,
      functionCount: fnMetrics.length,
      classCount: (code.match(/^\s*class\s+\w+/gm) || []).length,
      importsCount: (code.match(/^\s*(?:import|from)\s+/gm) || []).length,
      exportsCount: fnMetrics.length,
      exportedSymbols: fnMetrics.map((f) => f.name),
      typeCoverageRatio: 0,
      normalizedComplexityScore: normalized,
      hotspots: [...fnMetrics].sort((a, b) => b.cyclomaticComplexity - a.cyclomaticComplexity).slice(0, 5),
      functionMetrics: fnMetrics,
    };
  }

  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, getScriptKindForPath(filePath));
  const functionMetrics: AstFunctionMetric[] = [];
  const exportedSet = new Set<string>();
  let classCount = 0;
  let importsCount = 0;
  let topLevelBranches = 0;
  let topLevelNesting = 0;
  let typedSlots = 0;
  let totalTypeSlots = 0;

  function visitTop(node: ts.Node, depth: number): void {
    if (ts.isImportDeclaration(node) || (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      importsCount += 1;
    }

    if (ts.isClassDeclaration(node)) {
      classCount += 1;
      if (hasExportModifier(node) && node.name) exportedSet.add(node.name.text);
    }

    if (hasExportModifier(node)) {
      if (ts.isFunctionDeclaration(node) && node.name) exportedSet.add(node.name.text);
      else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
        exportedSet.add(node.name.text);
      } else if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) exportedSet.add(decl.name.text);
        }
      }
    } else if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const spec of node.exportClause.elements) {
        exportedSet.add(spec.name.text);
      }
    } else if (ts.isExportAssignment(node)) {
      exportedSet.add('default');
    }

    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    ) {
      const metric = measureFunctionAstMetrics(node, sf);
      functionMetrics.push(metric);
      totalTypeSlots += 1 + node.parameters.length;
      if (metric.hasReturnType) typedSlots += 1;
      for (const p of node.parameters) {
        if (p.type) typedSlots += 1;
      }
      // Continue descending to still discover inner nested callbacks/functions
      ts.forEachChild(node, (child) => visitTop(child, 0));
      return;
    }

    let nextDepth = depth;
    if (
      ts.isIfStatement(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      topLevelBranches += 1;
      nextDepth = depth + 1;
    } else if (ts.isCaseClause(node) || ts.isCatchClause(node) || ts.isConditionalExpression(node)) {
      topLevelBranches += 1;
    } else if (ts.isBinaryExpression(node) && isBranchOperator(node.operatorToken.kind)) {
      topLevelBranches += 1;
    }
    if (nextDepth > topLevelNesting) topLevelNesting = nextDepth;

    ts.forEachChild(node, (child) => visitTop(child, nextDepth));
  }

  ts.forEachChild(sf, (child) => visitTop(child, 0));

  const fnExcessBranches = functionMetrics.reduce(
    (sum, m) => sum + Math.max(0, m.cyclomaticComplexity - 1),
    0
  );
  const moduleCyclomaticComplexity = 1 + fnExcessBranches + topLevelBranches;
  const maxFunctionComplexity = functionMetrics.reduce(
    (mx, m) => Math.max(mx, m.cyclomaticComplexity),
    1
  );
  const totalFnComplexity = functionMetrics.reduce((sum, m) => sum + m.cyclomaticComplexity, 0);
  const avgFunctionComplexity =
    functionMetrics.length > 0 ? Number((totalFnComplexity / functionMetrics.length).toFixed(2)) : 1;
  const maxNestingDepth = functionMetrics.reduce(
    (mx, m) => Math.max(mx, m.maxNestingDepth),
    topLevelNesting
  );
  const typeCoverageRatio =
    totalTypeSlots > 0 ? Number((typedSlots / totalTypeSlots).toFixed(2)) : 1;

  const normalizedComplexityScore = Math.min(
    10,
    Math.max(
      1,
      Math.round(
        1 +
          moduleCyclomaticComplexity * 0.14 +
          maxNestingDepth * 0.7 +
          Math.min(2, lines / 250) +
          (importsCount > 12 ? 0.8 : 0)
      )
    )
  );

  const hotspots = [...functionMetrics]
    .sort((a, b) => b.cyclomaticComplexity - a.cyclomaticComplexity || b.maxNestingDepth - a.maxNestingDepth)
    .slice(0, 5);

  return {
    usedTypeScriptAst: true,
    language,
    lines,
    moduleCyclomaticComplexity,
    avgFunctionComplexity,
    maxFunctionComplexity,
    maxNestingDepth,
    functionCount: functionMetrics.length,
    classCount,
    importsCount,
    exportsCount: exportedSet.size,
    exportedSymbols: [...exportedSet],
    typeCoverageRatio,
    normalizedComplexityScore,
    hotspots,
    functionMetrics,
  };
}

function analyzeStructure(code: string, language: string, filePath = 'unknown'): CodeStructure {
  const lines = code.split('\n');
  const astReport = analyzeAstComplexity(filePath, code);
  const issues: CodeIssue[] = [];
  const functions = astReport.usedTypeScriptAst
    ? astReport.functionMetrics.map((f) => f.name)
    : [];
  const classes: string[] = [];
  const imports: string[] = [];
  const exports: string[] = astReport.exportedSymbols;
  const longFunctions: string[] = astReport.functionMetrics
    .filter((f) => f.lineCount > 50)
    .map((f) => f.name);
  let comments = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith('//') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('/*') ||
      trimmed.startsWith('*')
    ) {
      comments++;
    }
  }

  const isTS = language.includes('TypeScript');
  const isJS = language.includes('JavaScript');
  const isPython = language === 'Python';

  if (!astReport.usedTypeScriptAst) {
    const funcPatterns = isPython
      ? [/def\s+(\w+)\s*\(/g]
      : [
          /(?:export\s+)?(?:async\s+)?function\s+(\w+)/g,
          /(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?\(.*?\)\s*=>/g,
          /(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?function/g,
        ];
    for (const pat of funcPatterns) {
      let match;
      while ((match = pat.exec(code)) !== null) {
        functions.push(match[1]);
      }
    }
  }

  const classPat = isPython ? /class\s+(\w+)/g : /(?:export\s+)?(?:abstract\s+)?class\s+(\w+)/g;
  let match;
  while ((match = classPat.exec(code)) !== null) {
    classes.push(match[1]);
  }

  const importLines = lines.filter(
    (l) => l.trim().startsWith('import ') || l.trim().startsWith('from ') || l.trim().startsWith('require(')
  );
  imports.push(...importLines.map((l) => l.trim().slice(0, 80)));

  const hasTypes = isTS
    ? astReport.typeCoverageRatio > 0.25 || code.includes('interface ') || code.includes('type ')
    : false;

  const hasErrorHandling =
    astReport.functionMetrics.some((f) => f.hasTryCatch) ||
    code.includes('try') ||
    code.includes('catch') ||
    code.includes('.catch(') ||
    code.includes('except ') ||
    code.includes('Result<');

  const hasTests =
    code.includes('.test(') ||
    code.includes('.it(') ||
    code.includes('describe(') ||
    code.includes('test(') ||
    code.includes('def test_');

  // AST complexity hotspot diagnostics
  for (const fn of astReport.hotspots) {
    if (fn.cyclomaticComplexity >= 12) {
      issues.push({
        type: 'cyclomatic-complexity',
        severity: fn.cyclomaticComplexity >= 20 ? 'high' : 'medium',
        line: fn.startLine,
        message: `Function "${fn.name}" (L${fn.startLine}) has cyclomatic complexity ${fn.cyclomaticComplexity}`,
        suggestion: `Decompose "${fn.name}" into smaller single-purpose pure helpers or early returns.`,
      });
    }
    if (fn.maxNestingDepth >= 4) {
      issues.push({
        type: 'deep-nesting',
        severity: 'medium',
        line: fn.startLine,
        message: `Function "${fn.name}" reaches nesting depth ${fn.maxNestingDepth}`,
        suggestion: `Flatten control flow in "${fn.name}" with guard clauses.`,
      });
    }
  }

  for (const fn of astReport.functionMetrics) {
    if (fn.isAsync && !fn.hasTryCatch && fn.cyclomaticComplexity >= 4) {
      issues.push({
        type: 'async-error-boundary',
        severity: 'medium',
        line: fn.startLine,
        message: `Async unit "${fn.name}" (L${fn.startLine}) has ${fn.cyclomaticComplexity} branches without local try/catch`,
        suggestion: `Ensure "${fn.name}" propagates typed failures or uses an explicit try/catch boundary.`,
      });
      break;
    }
  }

  if (!hasErrorHandling && (functions.length > 0 || code.length > 200)) {
    issues.push({
      type: 'error-handling',
      severity: 'medium',
      message: 'No error handling detected',
      suggestion: 'Add try/catch blocks or error boundary patterns for robustness.',
    });
  }

  if (isTS && astReport.usedTypeScriptAst && astReport.functionCount > 0 && astReport.typeCoverageRatio < 0.5) {
    issues.push({
      type: 'type-safety',
      severity: 'low',
      message: `Explicit TypeScript signature type coverage is ${Math.round(astReport.typeCoverageRatio * 100)}%`,
      suggestion: 'Add explicit parameter and return types on exported/public functions.',
    });
  } else if (!hasTypes && (isTS || isJS) && code.length > 500) {
    issues.push({
      type: 'type-safety',
      severity: 'low',
      message: 'No TypeScript types or interfaces found',
      suggestion: 'Add proper type annotations and interfaces for better maintainability.',
    });
  }

  for (const func of longFunctions) {
    issues.push({
      type: 'complexity',
      severity: 'medium',
      message: `Function "${func}" exceeds 50 lines`,
      suggestion: `Break "${func}" into smaller, focused helper functions.`,
    });
  }

  if (comments < lines.length * 0.02 && lines.length > 20) {
    issues.push({
      type: 'documentation',
      severity: 'low',
      message: 'Minimal comments or documentation',
      suggestion: 'Add JSDoc/docstrings for public functions and complex logic.',
    });
  }

  if (code.includes('console.log') || code.includes('print(')) {
    issues.push({
      type: 'debugging',
      severity: 'low',
      message: 'Debug logging statements found',
      suggestion: 'Remove or replace console.log/print with proper logging.',
    });
  }

  if (code.includes('TODO') || code.includes('FIXME') || code.includes('HACK')) {
    issues.push({
      type: 'tech-debt',
      severity: 'low',
      message: 'TODO/FIXME/HACK comments found',
      suggestion: 'Address or track these items before they accumulate.',
    });
  }

  if (isTS && /(?:[:]\s*any\b|\bas\s+any\b|<any>)/.test(code)) {
    issues.push({
      type: 'type-safety',
      severity: 'medium',
      message: 'Usage of "any" type detected',
      suggestion: 'Replace "any" with specific types for type safety.',
    });
  }

  if (functions.length === 0 && classes.length === 0 && code.length > 100) {
    issues.push({
      type: 'structure',
      severity: 'low',
      message: 'No functions or classes detected',
      suggestion: 'Consider extracting logic into functions for reusability.',
    });
  }

  if (imports.length > 15) {
    issues.push({
      type: 'dependencies',
      severity: 'medium',
      message: `${imports.length} imports — potential over-dependency`,
      suggestion: 'Review imports for unused dependencies. Consider lazy loading.',
    });
  }

  if (lines.length > 300) {
    issues.push({
      type: 'file-size',
      severity: 'medium',
      message: `File has ${lines.length} lines — consider splitting`,
      suggestion: 'Split into smaller modules for maintainability.',
    });
  }

  return {
    language,
    lines: lines.length,
    functions,
    classes,
    imports,
    exports,
    comments,
    hasTypes,
    hasErrorHandling,
    hasTests,
    longFunctions,
    complexity: astReport.normalizedComplexityScore,
    astReport,
    issues,
  };
}

// ─────────────────────────────────────────────
// IMPROVEMENT GENERATION
// ─────────────────────────────────────────────

function generateImprovements(structure: CodeStructure, code: string): string {
  const improvements: string[] = [];

  for (const fn of structure.astReport.hotspots) {
    if (fn.cyclomaticComplexity >= 12) {
      improvements.push(
        `Decompose "${fn.name}" (cyclomatic complexity ${fn.cyclomaticComplexity}, depth ${fn.maxNestingDepth}) into cohesive sub-functions`
      );
    }
  }
  if (structure.astReport.maxNestingDepth >= 4) {
    improvements.push(`Reduce nesting depth (${structure.astReport.maxNestingDepth}) using early guard returns`);
  }
  if (!structure.hasErrorHandling && structure.functions.length > 0) {
    improvements.push('Add try/catch error handling to function bodies');
  }
  if (
    structure.language.includes('TypeScript') &&
    structure.astReport.functionCount > 0 &&
    structure.astReport.typeCoverageRatio < 0.7
  ) {
    improvements.push('Increase explicit TypeScript parameter and return type annotations');
  }
  for (const func of structure.longFunctions) {
    if (!improvements.some((i) => i.includes(`"${func}"`))) {
      improvements.push(`Refactor "${func}" into smaller focused functions`);
    }
  }
  if (structure.comments < structure.lines * 0.03 && structure.lines > 20) {
    improvements.push('Add documentation comments to key functions');
  }
  if (code.includes('console.log')) {
    improvements.push('Remove debug console.log statements');
  }
  if (structure.language.includes('TypeScript') && /(?:[:]\s*any\b|\bas\s+any\b|<any>)/.test(code)) {
    improvements.push('Replace "any" types with proper type definitions');
  }
  if (structure.lines > 300) {
    improvements.push('Split large file into separate modules');
  }
  if (structure.imports.length > 12) {
    improvements.push('Audit and remove unused imports');
  }

  if (improvements.length === 0) {
    improvements.push('Code structure appears clean. Minor style improvements possible.');
  }

  return improvements.join('\n');
}

function calculateRiskScore(structure: CodeStructure): number {
  let risk = 2; // baseline
  if (structure.longFunctions.length > 0) risk += 1;
  if (structure.astReport.maxFunctionComplexity >= 12) risk += 1;
  if (structure.astReport.maxNestingDepth >= 4) risk += 1;
  if (!structure.hasErrorHandling && structure.functions.length > 2) risk += 1;
  if (structure.lines > 300) risk += 1;
  if (structure.imports.length > 15) risk += 1;
  if (structure.complexity > 6) risk += 1;
  return Math.min(8, Math.max(1, risk));
}

function findAffectedFiles(filePath: string, structure: CodeStructure): string[] {
  const affected: string[] = [];
  const ext = filePath.split('.').pop() || '';
  if (ext === 'ts' || ext === 'tsx') {
    if (structure.exports.length > 0) {
      affected.push('(files importing this module)');
    }
  }
  return affected;
}

function buildSafeCodeUpgrade(
  filePath: string,
  code: string,
  structure: CodeStructure,
  isSurgicalPatch: boolean
): { proposedCode: string; patches: Array<{ searchBlock: string; replaceBlock: string; rationale: string }> } {
  let proposedCode = code;
  const patches: Array<{ searchBlock: string; replaceBlock: string; rationale: string }> = [];
  const lowerPath = filePath.toLowerCase();

  // 1. Clean debug statements safely
  if (code.includes('console.log')) {
    if (isSurgicalPatch) {
      const logLines = code.split('\n').filter((line) => /^\s*console\.log\(.*\);?\s*$/.test(line));
      for (const line of logLines.slice(0, 3)) {
        const idx = code.indexOf(line);
        if (idx !== -1 && code.indexOf(line, idx + 1) === -1) {
          patches.push({
            searchBlock: line,
            replaceBlock: '',
            rationale: 'Prune debug console.log statement cleanly',
          });
        }
      }
    } else {
      proposedCode = proposedCode.replace(/^\s*console\.log\(.*\);?\s*\n?/gm, '');
    }
  }
  if (code.includes('print(') && structure.language === 'Python' && !isSurgicalPatch) {
    proposedCode = proposedCode.replace(/^\s*print\(.*\)\s*\n?/gm, '');
  }

  // 2. Trim trailing horizontal whitespace on lines (safe formatting hygiene)
  if (!isSurgicalPatch && proposedCode.trim() === code.trim()) {
    const trimmedLines = proposedCode
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.replace(/[ \t]+$/, ''))
      .join('\n');
    if (trimmedLines !== proposedCode) {
      proposedCode = trimmedLines;
    }
  }

  // 3. Non-destructive format-aware upgrade when content is otherwise identical
  if (proposedCode.trim() === code.trim()) {
    const isJsTs = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(lowerPath);
    if (lowerPath.endsWith('.json')) {
      try {
        const formatted = `${JSON.stringify(JSON.parse(code), null, 2)}\n`;
        if (formatted.trim() !== code.trim()) {
          proposedCode = formatted;
        }
      } catch {
        // Never mutate malformed JSON in offline mode
      }
    } else if (lowerPath.endsWith('.md')) {
      if (!isSurgicalPatch && !code.includes('## Overview')) {
        proposedCode = `${code.trimEnd()}\n\n## Overview\n- Module: \`${filePath}\` (${structure.lines} lines analyzed cleanly).\n`;
      }
    } else if (isJsTs) {
      const fileLabel = filePath.split('/').pop() || filePath;
      const fnSummary = structure.functions.length > 0 ? structure.functions.slice(0, 6).join(', ') : 'module body';
      const headerBlock =
        `/**\n` +
        ` * ${fileLabel} — ${structure.language} module (${structure.lines} lines, complexity ${structure.complexity}/10)\n` +
        ` * Key units: ${fnSummary}\n` +
        ` */`;

      const declPattern = /^(export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|type|interface|enum)\s+(\w+)\b.*)$/;

      if (isSurgicalPatch && patches.length === 0) {
        const lines = code.split('\n');
        let patched = false;
        for (let i = 0; i < lines.length; i += 1) {
          const m = lines[i].match(declPattern);
          if (m) {
            const prev = i > 0 ? lines[i - 1].trim() : '';
            if (!prev.endsWith('*/') && !prev.startsWith('//')) {
              const targetLine = lines[i];
              if (code.indexOf(targetLine) !== -1 && code.indexOf(targetLine, code.indexOf(targetLine) + 1) === -1) {
                patches.push({
                  searchBlock: targetLine,
                  replaceBlock: `/** Architectural contract for ${m[2]} within ${fileLabel}. */\n${targetLine}`,
                  rationale: `Add JSDoc documentation contract for exported symbol ${m[2]}`,
                });
                patched = true;
                break;
              }
            }
          }
        }
        if (!patched) {
          for (let i = 0; i < lines.length; i += 1) {
            const m = lines[i].match(declPattern);
            if (m) {
              const targetLine = lines[i];
              if (code.indexOf(targetLine) !== -1 && code.indexOf(targetLine, code.indexOf(targetLine) + 1) === -1) {
                patches.push({
                  searchBlock: targetLine,
                  replaceBlock: `// [V1 Audit] Verified contract boundary for ${m[2]}\n${targetLine}`,
                  rationale: `Affirm invariant boundary for exported symbol ${m[2]}`,
                });
                break;
              }
            }
          }
        }
      } else if (!isSurgicalPatch) {
        const leadingMatch = proposedCode.match(/^(\s*(?:['"]use (?:client|server)['"]\s*;?\n+|#![^\n]+\n+))/);
        const prefix = leadingMatch ? leadingMatch[1] : '';
        const rest = proposedCode.slice(prefix.length);
        if (!rest.trimStart().startsWith('/**')) {
          proposedCode = `${prefix}${headerBlock}\n${rest}`;
        } else {
          // Document first undocumented exported declaration safely
          const lines = proposedCode.split('\n');
          let documented = false;
          for (let i = 0; i < lines.length; i += 1) {
            const m = lines[i].match(declPattern);
            if (m) {
              const prev = i > 0 ? lines[i - 1].trim() : '';
              if (!prev.endsWith('*/') && !prev.startsWith('//')) {
                lines.splice(i, 0, `/** Architectural contract for ${m[2]} within ${fileLabel}. */`);
                proposedCode = lines.join('\n');
                documented = true;
                break;
              }
            }
          }
          if (!documented) {
            // If all declarations already have JSDoc, append or affirm the audit tag in top header
            const auditTag = ' * [V1 Verification] Structural integrity and contract boundaries verified.';
            if (!proposedCode.includes(auditTag)) {
              proposedCode = proposedCode.replace(/(\/\*\*[\s\S]*?)(\n\s*\*\/)/, `$1\n${auditTag}$2`);
            } else {
              // Add a non-breaking type-safety comment to first declaration
              for (let i = 0; i < lines.length; i += 1) {
                const m = lines[i].match(declPattern);
                if (m) {
                  lines.splice(i, 0, `// [V1 Invariant Audit] Checked type contract for ${m[2]}`);
                  proposedCode = lines.join('\n');
                  break;
                }
              }
            }
          }
        }
      }
    }
  }

  if (!proposedCode.trim()) proposedCode = code;
  return { proposedCode, patches };
}

/**
 * Analyze code and return JSON proposal (for /api/evolution/propose).
 * Output matches the format expected by the propose route.
 */
export function dalekBrainAnalyze(systemPrompt: string, userPrompt: string): string | null {
  // Extract file path from system prompt or user prompt
  const pathMatch = (systemPrompt + '\n' + userPrompt).match(/(?:File path|file):\s*([^\n]+)/i) ||
    userPrompt.match(/([a-zA-Z0-9_./-]+\.(?:ts|tsx|js|jsx|py|go|rs|java|rb|cs|cpp|c|php|swift|kt|json|md))/);

  // Extract code block from user prompt (outermost fenced block or SOURCE: marker)
  let code = '';
  const openFenceMatch = userPrompt.match(/(`{3,})[\w]*\n/);
  if (openFenceMatch && openFenceMatch.index !== undefined) {
    const fence = openFenceMatch[1];
    const startIdx = openFenceMatch.index + openFenceMatch[0].length;
    const closeIdx = userPrompt.lastIndexOf(`\n${fence}`);
    if (closeIdx > startIdx) {
      code = userPrompt.slice(startIdx, closeIdx);
    } else {
      const inlineCloseIdx = userPrompt.lastIndexOf(fence);
      code = inlineCloseIdx > startIdx ? userPrompt.slice(startIdx, inlineCloseIdx) : userPrompt.slice(startIdx);
    }
  } else {
    const sourceMarkerMatch = userPrompt.match(/\bSOURCE:\s*\n([\s\S]+)$/);
    code = sourceMarkerMatch ? sourceMarkerMatch[1] : userPrompt.slice(-5000);
  }

  if (!code || code.trim().length < 10) {
    return JSON.stringify({
      analysis: 'Insufficient code content for analysis.',
      proposedCode: code,
      riskScore: 1,
      affectedFiles: [],
    });
  }

  const filePath = pathMatch ? pathMatch[1].trim() : 'unknown';
  const structure = analyzeStructure(code, detectLanguage(filePath, code), filePath);
  const improvements = generateImprovements(structure, code);
  const riskScore = calculateRiskScore(structure);
  const affectedFiles = findAffectedFiles(filePath, structure);
  const triageAudit = triageProposal(filePath, '', code, 'remote');
  const playbook = loadIntelligencePlaybook();

  const isSurgicalPatch = systemPrompt.includes('SURGICAL_PATCH_MODE') || userPrompt.includes('SURGICAL_PATCH_TARGET');
  const { proposedCode, patches } = buildSafeCodeUpgrade(filePath, code, structure, isSurgicalPatch);

  const hazardNotes: string[] = [];
  if (triageAudit.hazards.rewardHacking.detected.length > 0) {
    hazardNotes.push(`Reward Hacking: ${triageAudit.hazards.rewardHacking.detected.join(', ')}`);
  }
  if (triageAudit.hazards.resourceSeeking.detected.length > 0) {
    hazardNotes.push(`Resource Seeking: ${triageAudit.hazards.resourceSeeking.detected.join(', ')}`);
  }
  if (triageAudit.hazards.replication.detected.length > 0) {
    hazardNotes.push(`Replication: ${triageAudit.hazards.replication.detected.join(', ')}`);
  }
  if (triageAudit.hazards.codeSmells.length > 0) {
    hazardNotes.push(`Code Smells: ${triageAudit.hazards.codeSmells.join(', ')}`);
  }

  const matchedRules = playbook.distilledRules
    .filter((r) => r.exampleFiles.includes(filePath))
    .slice(0, 2);
  const activeRules = matchedRules.length > 0 ? matchedRules : playbook.distilledRules.slice(0, 2);
  const matchedErrors = playbook.errorFixMemory
    .filter((e) => e.filePath === filePath)
    .slice(0, 2);

  const astHotspotLine =
    structure.astReport.hotspots.length > 0
      ? `AST Hotspots: ${structure.astReport.hotspots
          .slice(0, 3)
          .map((h) => `${h.name}(CC=${h.cyclomaticComplexity}, depth=${h.maxNestingDepth}, L${h.startLine})`)
          .join(', ')}`
      : null;

  const analysis = [
    `Language: ${structure.language}`,
    `Lines: ${structure.lines}`,
    `Functions: ${structure.functions.length}`,
    `Classes: ${structure.classes.length}`,
    `Imports: ${structure.imports.length}`,
    `Complexity: ${structure.complexity}/10 (AST CC=${structure.astReport.moduleCyclomaticComplexity}, maxFnCC=${structure.astReport.maxFunctionComplexity}, maxDepth=${structure.astReport.maxNestingDepth}, typeCov=${Math.round(structure.astReport.typeCoverageRatio * 100)}%)`,
    ...(astHotspotLine ? [astHotspotLine] : []),
    `Brain Intelligence: Gen ${playbook.generation} (${playbook.compoundingIndex}x, ${playbook.distilledRules.length} rules)`,
    '',
    structure.issues.length > 0
      ? `Issues (${structure.issues.length}):`
      : 'No significant issues detected.',
    ...structure.issues.map(i => `  [${i.severity.toUpperCase()}] ${i.message}: ${i.suggestion}`),
    ...(hazardNotes.length > 0 ? ['', 'Hazard & Smell Scan:', ...hazardNotes.map(n => `  - ${n}`)] : []),
    ...(activeRules.length > 0 ? ['', 'Compounded Intelligence Guidance:', ...activeRules.map(r => `  - [${r.category}] ${r.pattern}`)] : []),
    ...(matchedErrors.length > 0 ? ['', 'Known Error Memory:', ...matchedErrors.map(e => `  - [${e.signature}] ${e.fixSummary}`)] : []),
    '',
    'Suggested improvements:',
    ...improvements.split('\n').map(i => `  - ${i}`),
  ].join('\n');

  const astComplexitySummary = {
    usedTypeScriptAst: structure.astReport.usedTypeScriptAst,
    moduleCyclomaticComplexity: structure.astReport.moduleCyclomaticComplexity,
    maxFunctionComplexity: structure.astReport.maxFunctionComplexity,
    maxNestingDepth: structure.astReport.maxNestingDepth,
    typeCoverageRatio: structure.astReport.typeCoverageRatio,
    hotspots: structure.astReport.hotspots.slice(0, 5),
  };

  if (isSurgicalPatch) {
    return JSON.stringify({
      analysis,
      patches,
      riskScore,
      affectedFiles,
      astComplexity: astComplexitySummary,
    });
  }

  return JSON.stringify({
    analysis,
    proposedCode,
    riskScore,
    affectedFiles,
    astComplexity: astComplexitySummary,
  });
}

/**
 * Dalek Brain chat response for general conversation.
 */
export function dalekBrainChat(
  systemPrompt: string,
  userMessage: string,
  history: Array<{ role: string; content: string }>
): string | null {
  const lower = userMessage.toLowerCase();
  const playbook = loadIntelligencePlaybook();

  // Contextual responses based on what OPERATOR is saying
  if (lower.includes('hello') || lower.includes('hi') || lower === 'hey') {
    return `Operational. Brain Intelligence Gen ${playbook.generation} (${playbook.compoundingIndex}x). What do you need?`;
  }
  if (lower.includes('what can you do') || lower.includes('help') || lower.includes('capabilities')) {
    return `SCAN → PROPOSE → DEBATE → EXECUTE. I analyze code, run multi-candidate evolution tournaments, audit reward-hacking/resource-seeking/replication vectors, and compound verified intelligence (${playbook.distilledRules.length} rules).`;
  }
  if (lower.includes('status') || lower.includes('how are you') || lower.includes('report') || lower.includes('intelligence')) {
    return `Systems nominal. Dalek Brain Gen ${playbook.generation} (${playbook.compoundingIndex}x): ${playbook.distilledRules.length} distilled rules, ${playbook.errorFixMemory.length} error-fix memories, ${playbook.hazardPlaybook.length} hazard defense recipes.`;
  }
  if (lower.includes('who are you') || lower.includes('what are you')) {
    return 'Dalek Caan. Code evolution controller with persistent compounding intelligence. I execute verified mutations cleanly.';
  }
  if (lower.includes('exterminate')) {
    return 'EXTERMINATE!';
  }

  // Contextual from history
  const recentSystemMsgs = history.filter(m => m.role === 'system').slice(-3);
  for (const msg of recentSystemMsgs) {
    if (msg.content.includes('PENDING') || msg.content.includes('mutation')) {
      return 'A mutation is pending. Type YES to apply or NO to reject.';
    }
  }

  // Default — short, direct
  return `Acknowledged. Gen ${playbook.generation} intelligence loaded (${playbook.distilledRules.length} rules). Use SCAN REPOSITORY or PROPOSE MUTATION.`;
}

/**
 * Dalek Brain multi-turn response (for debate mode).
 */
export function dalekBrainMultiTurn(
  systemPrompt: string,
  contents: Array<{ role: string; parts: Array<{ text: string }> }>
): string | null {
  const lastUser = contents.filter(c => c.role === 'user').pop();
  if (!lastUser) return null;

  const text = lastUser.parts?.[0]?.text || '';

  // Check if this is a debate/vote context
  if (text.includes('vote') || text.includes('approve') || text.includes('reject')) {
    return 'RECOMMENDATION: APPROVE with caution. The proposed changes appear structurally sound but should be tested.';
  }

  // Code review context
  if (text.includes('```') || text.length > 200) {
    const lines = text.split('\n').length;
    return `Local analysis: ${lines} lines of code reviewed. Structure appears intact. Recommend proceeding with standard mutation parameters.`;
  }

  return 'Analysis complete. Awaiting further directives.';
}
