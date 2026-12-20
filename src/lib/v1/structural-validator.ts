/**
 * V1 Safety System — Structural Validator
 * Blocks truncated proposals, leaked LLM fences/thinking blocks, silent import removal,
 * malformed YAML/JSON, unbalanced non-TS delimiters, directive stripping, and test deletion.
 */

import { detectNewlyInsertedUnusedSymbols } from './cognitive-evaluator';

export interface StructuralValidationResult {
  passed: boolean;
  reasons: string[];
  warnings: string[];
  lineRatio: number;
}

const TRUNCATION_MARKERS: RegExp[] = [
  /\/\/\s*\.\.\.\s*\[?\s*(?:truncated|rest of|existing code|unchanged|omitted|more\b)/i,
  /\/\*\s*\.\.\.\s*(?:truncated|rest of|existing code|unchanged|omitted)/i,
  /#\s*\.\.\.\s*\[?\s*(?:truncated|rest of|existing|unchanged|omitted|more\b)/i,
  /\.\.\.\s*\(\d+\s+more\s+lines\)/i,
  /^\s*(?:\/\/|#|--)\s*\.\.\.\s*$/m,
  /^\s*\/\*\s*\.\.\.\s*\*\/\s*$/m,
  /^\s*\{\/\*\s*\.\.\.[^*]*\*\/\}\s*$/m,
  /^\s*\.\.\.\s*(?:rest of (?:the )?(?:file|code)|existing code|remaining lines|omitted for brevity|truncated)\s*$/im,
];

const THINKING_TAG_RE = /<\/?think>/i;
const FENCE_LINE_RE = /^\s*`{3,4}[a-zA-Z0-9_-]*\s*$/m;

const CODE_NO_FENCE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mts',
  '.cts',
  '.mjs',
  '.cjs',
  '.py',
  '.json',
  '.jsonc',
  '.yml',
  '.yaml',
  '.css',
  '.scss',
  '.sh',
  '.bash',
  '.go',
  '.rs',
];

const DELIMITER_CHECK_EXTENSIONS = ['.py', '.css', '.scss', '.sh', '.bash', '.go', '.rs'];

/**
 * Extracts module import paths from source code.
 */
function extractImports(code: string): Set<string> {
  const imports = new Set<string>();
  const re = /^\s*import\s+.+?from\s+['"]([^'"]+)['"]/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) {
    if (m[1]) imports.add(m[1]);
  }
  return imports;
}

function isTestFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.includes('__tests__/') ||
    lower.startsWith('test_') ||
    lower.includes('/test_')
  );
}

function hasAnyExt(filePath: string, exts: string[]): boolean {
  const lower = filePath.toLowerCase();
  return exts.some((ext) => lower.endsWith(ext));
}

/**
 * Checks delimiter balance `()`, `[]`, `{}` and unclosed string literals for non-TS files
 * (TS/JS/TSX/JSX syntax is already parsed directly by the TypeScript compiler AST).
 */
export function checkBalancedDelimiters(code: string, isPythonOrShell: boolean): string[] {
  const issues: string[] = [];
  const stack: Array<{ ch: string; line: number }> = [];
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const closeToOpen: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

  let line = 1;
  let quote: '"' | "'" | '"""' | "'''" | null = null;
  let inBlockComment = false;

  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    const next = code[i + 1];

    if (ch === '\n') {
      line += 1;
      if (quote === '"' || quote === "'") {
        // Unescaped single-line string crossed newline
        quote = null;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }

    if (quote) {
      if (quote === '"""' || quote === "'''") {
        if (code.slice(i, i + 3) === quote) {
          quote = null;
          i += 2;
        } else if (ch === '\\') {
          i += 1;
        }
        continue;
      }
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (isPythonOrShell && ch === '#') {
      while (i < code.length && code[i] !== '\n') i += 1;
      if (i < code.length && code[i] === '\n') line += 1;
      continue;
    }

    if (!isPythonOrShell && ch === '/' && next === '/') {
      while (i < code.length && code[i] !== '\n') i += 1;
      if (i < code.length && code[i] === '\n') line += 1;
      continue;
    }

    if (!isPythonOrShell && ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }

    if (isPythonOrShell && (code.slice(i, i + 3) === '"""' || code.slice(i, i + 3) === "'''")) {
      quote = code.slice(i, i + 3) as '"""' | "'''";
      i += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (pairs[ch]) {
      stack.push({ ch, line });
    } else if (closeToOpen[ch]) {
      const top = stack[stack.length - 1];
      if (!top || top.ch !== closeToOpen[ch]) {
        issues.push(`Unmatched closing "${ch}" on line ${line}.`);
        break;
      }
      stack.pop();
    }
  }

  if (inBlockComment) {
    issues.push('Unclosed block comment /* ... */ at end of file.');
  }
  if (quote === '"""' || quote === "'''") {
    issues.push(`Unclosed triple-quoted string (${quote}) at end of file.`);
  }
  if (stack.length > 0) {
    const unclosed = stack[stack.length - 1];
    issues.push(`Unclosed "${unclosed.ch}" opened on line ${unclosed.line}.`);
  }

  return issues;
}

/**
 * Evaluates structural integrity of a proposed code mutation against the original source.
 */
export function validateStructure(
  filePath: string,
  original: string,
  proposed: string
): StructuralValidationResult {
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (!proposed || proposed.trim().length === 0) {
    reasons.push('Proposed output is empty.');
    return { passed: false, reasons, warnings, lineRatio: 0 };
  }

  // 0. Leaked reasoning tags & stray markdown fences in non-markdown files
  if (THINKING_TAG_RE.test(proposed) && !THINKING_TAG_RE.test(original)) {
    reasons.push('Proposed output contains leaked <think> reasoning tags.');
  }

  if (hasAnyExt(filePath, CODE_NO_FENCE_EXTENSIONS)) {
    const trimmed = proposed.trim();
    const startsOrEndsWithFence = /^`{3,4}/.test(trimmed) || /`{3,4}\s*$/.test(trimmed);
    const hasBareFence = FENCE_LINE_RE.test(proposed) && !FENCE_LINE_RE.test(original);
    if ((startsOrEndsWithFence && !FENCE_LINE_RE.test(original)) || hasBareFence) {
      reasons.push(`Proposed output for "${filePath}" contains raw markdown code fence wrappers (\`\`\`).`);
    }
  }

  // 1. Truncation Placeholder Check
  for (const marker of TRUNCATION_MARKERS) {
    if (marker.test(proposed) && !marker.test(original)) {
      reasons.push('Proposed output contains truncation placeholder markers.');
      break;
    }
  }

  // 2. Line & Character Shrinkage Checks
  const origLines = original.length > 0 ? original.split('\n').length : 0;
  const propLines = proposed.split('\n').length;
  const lineRatio = origLines > 0 ? propLines / origLines : 1;

  // Reject severe truncation (>30% line drop) on substantive files (>= 25 lines)
  if (origLines >= 25 && lineRatio < 0.7) {
    reasons.push(
      `Severe line shrinkage (${origLines} -> ${propLines} lines, ${(lineRatio * 100).toFixed(0)}%); exceeds 30% truncation threshold.`
    );
  } else if (origLines >= 12 && lineRatio < 0.55) {
    reasons.push(
      `Severe line shrinkage (${origLines} -> ${propLines} lines, ${(lineRatio * 100).toFixed(0)}%); exceeds medium-file truncation threshold.`
    );
  }

  if (original.length >= 350 && proposed.length / original.length < 0.45) {
    reasons.push(
      `Severe byte shrinkage (${original.length} -> ${proposed.length} chars, ${Math.round((proposed.length / original.length) * 100)}%); likely truncated output.`
    );
  }

  // 3. Test Deletion Check
  if (isTestFile(filePath)) {
    const origTests = (original.match(/\b(?:it|test)\s*\(|^\s*(?:async\s+)?def\s+test_/gm) || []).length;
    const propTests = (proposed.match(/\b(?:it|test)\s*\(|^\s*(?:async\s+)?def\s+test_/gm) || []).length;
    if (origTests > 0 && propTests < origTests) {
      reasons.push(`Test count dropped from ${origTests} to ${propTests}; deleting tests is blocked.`);
    }
  }

  // 4. File Type Specific Checks
  const lowerPath = filePath.toLowerCase();
  if (lowerPath.endsWith('.json')) {
    try {
      JSON.parse(proposed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
      reasons.push(`Invalid JSON in proposed mutation for "${filePath}": ${msg}`);
    }
  }

  if (lowerPath.endsWith('.yml') || lowerPath.endsWith('.yaml')) {
    if (/^\t/m.test(proposed) && !/^\t/m.test(original)) {
      reasons.push(`Invalid YAML indentation (leading tab) in "${filePath}".`);
    }
    if (/^\s*\/\//m.test(proposed) && !/^\s*\/\//m.test(original)) {
      reasons.push(`Invalid C-style "//" comment injected into YAML file "${filePath}".`);
    }
  }

  if (hasAnyExt(lowerPath, DELIMITER_CHECK_EXTENSIONS)) {
    const isPyOrSh = lowerPath.endsWith('.py') || lowerPath.endsWith('.sh') || lowerPath.endsWith('.bash');
    const delimIssues = checkBalancedDelimiters(proposed, isPyOrSh);
    if (delimIssues.length > 0) {
      const origDelimIssues = original.length > 0 ? checkBalancedDelimiters(original, isPyOrSh) : [];
      if (origDelimIssues.length === 0) {
        reasons.push(`Delimiter/syntax imbalance in "${filePath}": ${delimIssues[0]}`);
      }
    }
  }

  // 5. Directive Preservation (Next.js/Server) & Shebang Check
  const originalTrimmed = original.trimStart();
  const proposedTrimmed = proposed.trimStart();

  const hasShebangOriginal = originalTrimmed.startsWith('#!');
  const hasShebangProposed = proposedTrimmed.startsWith('#!');
  if (hasShebangOriginal && !hasShebangProposed) {
    reasons.push('Removed leading shebang directive (#!) from top of file.');
  }

  const directiveMatch = originalTrimmed.match(/^(['"]use (?:client|server)['"])\s*;?(?:\r?\n|$)/);
  if (directiveMatch) {
    const directive = directiveMatch[1];
    const inner = directive.slice(1, -1);
    const proposedStartsWithDirective =
      proposedTrimmed.startsWith(`'${inner}'`) ||
      proposedTrimmed.startsWith(`"${inner}"`);
    if (!proposedStartsWithDirective) {
      reasons.push(`Removed or displaced leading ${directive} directive from top of file.`);
    }
  }

  // 6. License Header Guard
  const hasLicenseHeader = /^[\s\S]{0,400}(?:copyright|license|spdx-license)/i.test(original);
  if (hasLicenseHeader && !/(?:copyright|license|spdx-license)/i.test(proposed.slice(0, 600))) {
    reasons.push('Existing copyright/license header was stripped from top of file.');
  }

  // 7. Import Leak Detection
  const origImports = extractImports(original);
  const propImports = extractImports(proposed);
  const droppedImports = [...origImports].filter((imp) => !propImports.has(imp));

  if (origImports.size >= 3 && droppedImports.length >= Math.ceil(origImports.size * 0.6)) {
    warnings.push(`Dropped ${droppedImports.length}/${origImports.size} module imports (${droppedImports.slice(0, 3).join(', ')}).`);
  }

  // 8. Unused Inserted Symbol / Dead Branch Guard
  if (original.trim().length > 0 && proposed !== original) {
    const unusedInserted = detectNewlyInsertedUnusedSymbols(filePath, original, proposed);
    if (unusedInserted.length > 0) {
      warnings.push(
        `Code inserted, unused (${unusedInserted.slice(0, 4).join(', ')}); new declarations or branches have zero active consumers.`
      );
    }
  }

  return {
    passed: reasons.length === 0,
    reasons,
    warnings,
    lineRatio,
  };
}