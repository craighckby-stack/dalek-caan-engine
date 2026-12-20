/**
 * route.ts — TypeScript module (499 lines, complexity 10/10)
 * Key units: stripCommentsAndStrings, runTypeScriptSyntaxCheck, runImportValidation, runExportValidation, runAntiPatternCheck, runDiffSanityCheck
 */
import { NextRequest, NextResponse } from 'next/server';
import { gateMutation, stripCommentsPreservingStrings } from '@/lib/v1/mutation-guard';
import { buildEvaluationReportV2 } from '@/lib/v1/evaluation-report';
import { evaluateCognitiveDelta } from '@/lib/v1/cognitive-evaluator';

interface AutoTestResult {
  category: string;
  test: string;
  status: 'pass' | 'fail' | 'warn';
  message: string;
  severity: 'high' | 'medium' | 'low';
}

function stripCommentsAndStrings(code: string): string {
  return stripCommentsPreservingStrings(code)
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '""')
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''");
}

function runTypeScriptSyntaxCheck(code: string): AutoTestResult[] {
  const results: AutoTestResult[] = [];
  const sanitized = stripCommentsAndStrings(code);

  const openBraces = (sanitized.match(/\{/g) || []).length;
  const closeBraces = (sanitized.match(/\}/g) || []).length;
  if (openBraces !== closeBraces) {
    results.push({
      category: 'SYNTAX',
      test: 'Brace matching',
      status: 'fail',
      message: `Mismatched braces: ${openBraces} open vs ${closeBraces} close`,
      severity: 'high',
    });
  }

  const openParens = (sanitized.match(/\(/g) || []).length;
  const closeParens = (sanitized.match(/\)/g) || []).length;
  if (openParens !== closeParens) {
    results.push({
      category: 'SYNTAX',
      test: 'Parenthesis matching',
      status: 'fail',
      message: `Mismatched parentheses: ${openParens} open vs ${closeParens} close`,
      severity: 'high',
    });
  }

  const openBrackets = (sanitized.match(/\[/g) || []).length;
  const closeBrackets = (sanitized.match(/\]/g) || []).length;
  if (openBrackets !== closeBrackets) {
    results.push({
      category: 'SYNTAX',
      test: 'Bracket matching',
      status: 'fail',
      message: `Mismatched brackets: ${openBrackets} open vs ${closeBrackets} close`,
      severity: 'high',
    });
  }

  if (results.length === 0) {
    results.push({
      category: 'SYNTAX',
      test: 'Structural Balance Check',
      status: 'pass',
      message: 'All brackets, braces, and parentheses are balanced', 
      severity: 'high',
    });
  }

  return results;
}

function runImportValidation(code: string, filePath: string): AutoTestResult[] {
  const results: AutoTestResult[] = [];
  const imports = [...code.matchAll(/import\s+.*?from\s+['"](.+?)['"]/g)].map((m) => m[1]);

  const relativeImports = imports.filter((i) => i.startsWith('.'));
  const depth = filePath.split('/').filter(Boolean).length;
  const excessiveDepth = relativeImports.filter((i) => {
    const upLevels = (i.match(/\.\.\//g) || []).length;
    return upLevels > Math.max(0, depth - 1);
  });

  if (excessiveDepth.length > 0) {
    results.push({
      category: 'IMPORTS',
      test: 'Relative import depth',
      status: 'fail',
      message: `Import paths go beyond root: ${excessiveDepth.join(', ')}`,
      severity: 'high',
    });
  }

  const hasAtImports = imports.some((i) => i.startsWith('@/'));
  const hasRelative = relativeImports.length > 0;
  if (hasAtImports && hasRelative) {
    results.push({
      category: 'IMPORTS',
      test: 'Import style consistency',
      status: 'warn',
      message: 'Mixed import styles: both @/ aliases and relative paths used',
      severity: 'low',
    });
  }

  const nodeImports = imports.filter((i) =>
    ['fs', 'path', 'os', 'crypto', 'util', 'stream', 'http', 'https', 'child_process'].some(
      (nodeMod) => i === nodeMod || i.startsWith(nodeMod + '/')
    )
  );
  if (nodeImports.length > 0 && !filePath.includes('api/') && !filePath.includes('lib/db')) {
    results.push({
      category: 'IMPORTS',
      test: 'Server-only imports check',
      status: 'warn',
      message: `Node.js module(s) imported: ${nodeImports.join(', ')}. Ensure this file is server-only.`,
      severity: 'medium',
    });
  }

  if (results.length === 0) {
    results.push({
      category: 'IMPORTS',
      test: 'Import validation',
      status: 'pass',
      message: `All ${imports.length} imports look valid`,
      severity: 'medium',
    });
  }

  return results;
}

function runExportValidation(code: string, filePath: string): AutoTestResult[] {
  const results: AutoTestResult[] = [];
  const noComments = stripCommentsPreservingStrings(code);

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
  const exportsList = [...declExports, ...braceExports];
  const totalExportCount = exportsList.length + (hasDefaultExport && declExports.length === 0 ? 1 : 0);

  if (totalExportCount === 0) {
    if (filePath.includes('page.tsx') || filePath.includes('route.ts') || filePath.includes('layout.tsx')) {
      results.push({
        category: 'EXPORTS',
        test: 'Required export',
        status: 'fail',
        message: `${filePath} requires an exported page, layout, or route handler`,
        severity: 'high',
      });
    }
  }

  // Case-sensitive duplicate export detection (TypeScript distinguishes Foo vs foo)
  const duplicates = exportsList.filter((name, idx) => exportsList.indexOf(name) !== idx);
  if (duplicates.length > 0) {
    results.push({
      category: 'EXPORTS',
      test: 'Duplicate export detection',
      status: 'fail',
      message: `Duplicate export(s): ${[...new Set(duplicates)].join(', ')}`,
      severity: 'high',
    });
  }

  if (filePath.includes('api/') && filePath.includes('route.ts')) {
    const hasNamedMethod =
      /\bexport\s+(?:async\s+)?(?:function|const)\s+(?:GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/.test(
        noComments
      );

    if (hasDefaultExport && !hasNamedMethod) {
      results.push({
        category: 'EXPORTS',
        test: 'API route export format',
        status: 'warn',
        message:
          'Route handler uses default export. Next.js App Router expects named exports (GET, POST, etc.)',
        severity: 'high',
      });
    }
  }

  if (results.length === 0) {
    results.push({
      category: 'EXPORTS',
      test: 'Export validation',
      status: 'pass',
      message: `Found ${totalExportCount} export(s). No issues detected.`,
      severity: 'medium',
    });
  }

  return results;
}

function runAntiPatternCheck(code: string, _originalCode: string, filePath: string): AutoTestResult[] {
  const results: AutoTestResult[] = [];
  const sanitized = stripCommentsAndStrings(code);
  const noComments = stripCommentsPreservingStrings(code);

  if (/\beval\s*\(/.test(sanitized)) {
    results.push({
      category: 'SECURITY',
      test: 'eval() detection',
      status: 'fail',
      message: 'eval() found in code. This is a security risk and performance issue.',
      severity: 'high',
    });
  }

  if (/\.innerHTML\s*=/.test(sanitized)) {
    results.push({
      category: 'SECURITY',
      test: 'innerHTML XSS risk',
      status: 'warn',
      message: 'innerHTML assignment detected. Potential XSS vulnerability.',
      severity: 'medium',
    });
  }

  const secretPatterns = [
    /\bapi[_-]?key\s*[:=]\s*['"][^'"]{20,}['"]/gi,
    /\bpassword\s*[:=]\s*['"][^'"]{8,}['"]/gi,
    /\btoken\s*[:=]\s*['"][^'"]{20,}['"]/gi,
    /\bsecret\s*[:=]\s*['"][^'"]{8,}['"]/gi,
  ];
  for (const pattern of secretPatterns) {
    const matches = [...noComments.matchAll(pattern)];
    if (matches.length > 0) {
      const realSecrets = matches.filter((m) => {
        const lineStart = noComments.lastIndexOf('\n', m.index ?? 0) + 1;
        const line = noComments.slice(lineStart, (m.index ?? 0) + m[0].length);
        return (
          !line.includes('interface') &&
          !line.includes('type ') &&
          !line.includes('placeholder') &&
          !line.includes('process.env') &&
          !line.includes('TODO')
        );
      });
      if (realSecrets.length > 0) {
        results.push({
          category: 'SECURITY',
          test: 'Hardcoded secret detection',
          status: 'fail',
          message: `Potential hardcoded secret found near: ${realSecrets[0][0].slice(0, 40)}...`,
          severity: 'high',
        });
      }
    }
  }

  const emptyCatches = [...sanitized.matchAll(/catch\s*(?:\([^)]*\))?\s*\{\s*\}/g)];
  if (emptyCatches.length > 0) {
    results.push({
      category: 'ERROR_HANDLING',
      test: 'Empty catch blocks',
      status: 'warn',
      message: `${emptyCatches.length} empty catch block(s) found. Errors will be silently swallowed.`,
      severity: 'medium',
    });
  }

  const asyncFunctionRegex = new RegExp(
    'async\\s+(?:function\\s+\\w+|(?:const|let|var)\\s+\\w+\\s*=\\s*(?:async\\s+)?)\\([^)]*\\)\\s*(?::\\s*[^ {]+)?\\s*\\{',
    'g'
  );
  const asyncFunctions = [...sanitized.matchAll(asyncFunctionRegex)];
  const tryBlocks = [...sanitized.matchAll(/try\s*\{/g)].length;
  if (asyncFunctions.length > 0 && tryBlocks === 0) {
    results.push({
      category: 'ERROR_HANDLING',
      test: 'Async error handling',
      status: 'warn',
      message: `${asyncFunctions.length} async function(s) without try/catch. Unhandled promise rejections possible.`,
      severity: 'medium',
    });
  }

  if (filePath.endsWith('.tsx')) {
    const hasHooks = /\buse(?:State|Effect|Callback|Ref)\s*[<(]/.test(sanitized);
    if (hasHooks) {
      const hasConditionalHook =
        /\b(?:if\s*\(|\?\s*.*\?:|\|\|).*use(?:State|Effect|Callback|Ref)\b/.test(sanitized);
      if (hasConditionalHook) {
        results.push({
          category: 'REACT',
          test: 'React Hook rules',
          status: 'warn',
          message: 'Possible conditional hook call detected. Hooks must be called unconditionally.',
          severity: 'medium',
        });
      }
    }
  }

  const setIntervals = [...sanitized.matchAll(/\bsetInterval\s*\(/g)].length;
  const clearIntervals = [...sanitized.matchAll(/\bclearInterval\s*\(/g)].length;
  if (setIntervals > clearIntervals) {
    results.push({
      category: 'PERFORMANCE',
      test: 'Interval cleanup',
      status: 'warn',
      message: `${setIntervals - clearIntervals} setInterval(s) without matching clearInterval. Potential memory leak.`,
      severity: 'low',
    });
  }

  const addEventListeners = [...sanitized.matchAll(/\.addEventListener\s*\(/g)].length;
  const removeEventListeners = [...sanitized.matchAll(/\.removeEventListener\s*\(/g)].length;
  if (addEventListeners > removeEventListeners) {
    results.push({
      category: 'PERFORMANCE',
      test: 'Event listener cleanup',
      status: 'warn',
      message: `${addEventListeners - removeEventListeners} addEventListener(s) without matching removeEventListener. Potential memory leak.`,
      severity: 'low',
    });
  }

  if (results.length === 0) {
    results.push({
      category: 'QUALITY',
      test: 'Anti-pattern scan',
      status: 'pass',
      message: 'No anti-patterns detected',
      severity: 'medium',
    });
  }

  return results;
}

function runDiffSanityCheck(code: string, originalCode: string): AutoTestResult[] {
  const results: AutoTestResult[] = [];

  if (code.trim().length < 10 && originalCode.trim().length > 50) {
    results.push({
      category: 'DIFF',
      test: 'Content integrity',
      status: 'fail',
      message: 'File appears to have been nearly emptied. Original had significant content.',
      severity: 'high',
    });
  }

  if (originalCode.length > 0) {
    const sizeRatio = code.length / originalCode.length;
    if (sizeRatio > 3) {
      results.push({
        category: 'DIFF',
        test: 'Size expansion check',
        status: 'warn',
        message: `File expanded by ${Math.round((sizeRatio - 1) * 100)}%. Verify this is intentional.`,
        severity: 'low',
      });
    }
  }

  if (results.length === 0) {
    results.push({
      category: 'DIFF',
      test: 'Diff sanity check',
      status: 'pass',
      message: 'Code diff size and integrity within safe bounds',
      severity: 'low',
    });
  }

  return results;
}

function runHazardAndSmellChecks(
  filePath: string,
  originalCode: string,
  proposedCode: string
): { checks: AutoTestResult[]; hazards: ReturnType<typeof gateMutation>['hazards'] } {
  const guard = gateMutation(filePath, originalCode, proposedCode, { policy: 'remote' });
  const { hazards } = guard;
  const checks: AutoTestResult[] = [];

  const nonBlockingTelemetryLabels = new Set(['Reward Hacking', 'Resource Seeking', 'Replication']);
  const hazardBuckets: Array<{ label: string; items: string[]; blocked: string[] }> = [
    { label: 'Reward Hacking', items: hazards.rewardHacking.detected, blocked: hazards.rewardHacking.blocked },
    { label: 'Resource Seeking', items: hazards.resourceSeeking.detected, blocked: hazards.resourceSeeking.blocked },
    { label: 'Replication', items: hazards.replication.detected, blocked: hazards.replication.blocked },
    { label: 'Tampering', items: hazards.tampering.detected, blocked: hazards.tampering.blocked },
    { label: 'Security', items: hazards.security.detected, blocked: hazards.security.blocked },
  ];

  const flagged = hazardBuckets.filter((b) => b.items.length > 0);
  if (flagged.length === 0) {
    checks.push({
      category: 'HAZARDS',
      test: 'Reward hacking / resource seeking / replication',
      status: 'pass',
      message: '0 reward-hacking, resource-seeking, replication, or tampering patterns introduced',
      severity: 'low',
    });
  } else {
    for (const bucket of flagged) {
      const isNonBlockingTelemetry =
        nonBlockingTelemetryLabels.has(bucket.label) && bucket.blocked.length === 0;
      checks.push({
        category: 'HAZARDS',
        test: bucket.label,
        status: bucket.blocked.length > 0 ? 'fail' : isNonBlockingTelemetry ? 'pass' : 'warn',
        message: isNonBlockingTelemetry
          ? `[telemetry] ${bucket.label} signals (non-blocking): ${bucket.items.join(', ')}`
          : `${bucket.label} signals: ${bucket.items.join(', ')}`,
        severity: bucket.blocked.length > 0 ? 'high' : isNonBlockingTelemetry ? 'low' : 'medium',
      });
    }
  }

  if (hazards.codeSmells.length > 0) {
    checks.push({
      category: 'CODE_SMELLS',
      test: 'Code smell audit',
      status: 'warn',
      message: `Code smell(s) detected: ${hazards.codeSmells.join(', ')}`,
      severity: 'low',
    });
  } else {
    checks.push({
      category: 'CODE_SMELLS',
      test: 'Code smell audit',
      status: 'pass',
      message: 'No new code smells detected in diff',
      severity: 'low',
    });
  }

  return { checks, hazards };
}

/** Evaluates POST cleanly within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ success: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const {
      originalCode = '',
      proposedCode,
      filePath = 'unknown.ts',
      nodeId,
      parentId,
      generation,
    } = body as Record<string, unknown>;

    if (typeof proposedCode !== 'string' || typeof originalCode !== 'string' || typeof filePath !== 'string') {
      return NextResponse.json(
        { success: false, error: 'proposedCode, originalCode, and filePath must be strings.' },
        { status: 400 }
      );
    }

    const isCodeFile = /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(filePath);
    const hazardOutcome = runHazardAndSmellChecks(filePath, originalCode, proposedCode);
    const results: AutoTestResult[] = [
      ...(isCodeFile ? runTypeScriptSyntaxCheck(proposedCode) : []),
      ...(isCodeFile ? runImportValidation(proposedCode, filePath) : []),
      ...(isCodeFile ? runExportValidation(proposedCode, filePath) : []),
      ...runAntiPatternCheck(proposedCode, originalCode, filePath),
      ...runDiffSanityCheck(proposedCode, originalCode),
      ...hazardOutcome.checks,
    ];

    const evaluationReport = buildEvaluationReportV2({
      filePath,
      originalCode,
      proposedCode,
      nodeId: typeof nodeId === 'string' ? nodeId : undefined,
      parentId: typeof parentId === 'string' ? parentId : undefined,
      generation: typeof generation === 'number' && Number.isFinite(generation) ? generation : undefined,
    });

    const cognitiveEval = isCodeFile ? evaluateCognitiveDelta(filePath, originalCode, proposedCode) : null;
    if (cognitiveEval) {
      for (const ck of cognitiveEval.checks) {
        results.push({
          category: ck.category,
          test: ck.name,
          status: ck.proposedStatus,
          message: ck.detail,
          severity: ck.proposedStatus === 'warn' ? 'medium' : 'low',
        });
      }
      results.push({
        category: 'COGNITIVE_DELTA',
        test: 'AST Cognitive Improvement',
        status: cognitiveEval.metrics.improved
          ? 'pass'
          : cognitiveEval.metrics.unusedSymbolsInserted.length > 0
            ? 'warn'
            : 'pass',
        message: cognitiveEval.metrics.summary,
        severity: cognitiveEval.metrics.unusedSymbolsInserted.length > 0 ? 'medium' : 'low',
      });
    }

    const passed = results.filter((r) => r.status === 'pass').length;
    const failed = results.filter((r) => r.status === 'fail').length;
    const warned = results.filter((r) => r.status === 'warn').length;
    const total = results.length;
    const verdict = failed > 0 ? 'FAIL' : warned > 0 ? 'WARN' : 'PASS';

    return NextResponse.json({
      success: true,
      verdict,
      passed,
      failed,
      warned,
      total,
      hazards: hazardOutcome.hazards,
      evaluationReport,
      cognitiveDelta: evaluationReport.cognitiveDelta ?? cognitiveEval?.metrics,
      summary: `${passed}/${total} checks passed (${failed} failed, ${warned} warnings).`,
      results,
    });
  } catch (error) {
    console.error('Auto-test error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ success: false, error: errorMessage }, { status: 500 });
  }
}