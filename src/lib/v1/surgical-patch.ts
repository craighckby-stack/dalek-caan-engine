/**
 * V1 Safety System — AST-Guided Surgical Patch Engine
 * Enables safe, deterministic evolution of oversized files (>28KB / >35KB monoliths)
 * without single-pass context overflow or truncation.
 *
 * Pipeline:
 * 1. Extract imports header + high-signal AST section / bounded window (<=22KB).
 * 2. LLM proposes exact `{ searchBlock, replaceBlock }[]` surgical hunks.
 * 3. Server verifies uniqueness (exactly 1 match per hunk) & applies hunks atomically.
 * 4. Full reconstructed file is validated by V1 Gate Chain (AST diff, secrets, guard, structure).
 */

import ts from 'typescript';

/**
 * Strips model reasoning tags (such as <think>...</think> or <reasoning>...</reasoning>)
 * so reasoning traces do not corrupt JSON or fenced code extraction.
 */
export function stripThinkingTags(rawText: string): string {
  if (!rawText || typeof rawText !== 'string') return '';
  let cleaned = rawText
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<reasoning\b[^>]*>[\s\S]*?<\/reasoning>/gi, '');
  // Handle an unclosed leading <think> block when JSON follows or is truncated
  if (/^\s*<think\b[^>]*>/i.test(cleaned) && !/<\/think>/i.test(cleaned)) {
    const jsonFenceIdx = cleaned.search(/```(?:json)?\s*\n\s*\{/i);
    if (jsonFenceIdx !== -1) {
      cleaned = cleaned.slice(jsonFenceIdx);
    }
  }
  return cleaned.trim();
}

export interface SurgicalPatchHunk {
  searchBlock: string;
  replaceBlock: string;
  rationale?: string;
}

export interface PatchTargetWindow {
  strategy: 'ast-sections' | 'chunk-window';
  headerContext: string;
  targetSlice: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  sectionLabels: string[];
}

export interface SurgicalPatchResult {
  ok: boolean;
  patchedCode: string;
  appliedCount: number;
  skippedNoOps: number;
  failedReasons: string[];
}

function getScriptKindForPath(filePath: string): ts.ScriptKind | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return ts.ScriptKind.TS;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
  return null;
}

function getDeclarationLabel(stmt: ts.Statement): string {
  if (ts.isFunctionDeclaration(stmt)) return `function ${stmt.name?.text || 'default'}`;
  if (ts.isClassDeclaration(stmt)) return `class ${stmt.name?.text || 'default'}`;
  if (ts.isInterfaceDeclaration(stmt)) return `interface ${stmt.name.text}`;
  if (ts.isTypeAliasDeclaration(stmt)) return `type ${stmt.name.text}`;
  if (ts.isEnumDeclaration(stmt)) return `enum ${stmt.name.text}`;
  if (ts.isVariableStatement(stmt)) {
    const first = stmt.declarationList.declarations[0];
    if (first && ts.isIdentifier(first.name)) {
      return `const ${first.name.text}`;
    }
  }
  return 'statement';
}

/**
 * Extracts a focused, syntax-bounded window from an oversized file so an LLM
 * can propose exact surgical patches within single-pass token budgets.
 */
export function extractPatchTargetWindow(
  code: string,
  filePath: string,
  options?: { maxWindowChars?: number; focusSeed?: number }
): PatchTargetWindow {
  const maxWindowChars = Math.max(6000, Math.min(24000, options?.maxWindowChars ?? 16000));
  const normalized = code.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const totalLines = lines.length;

  // Preserve top imports / module context (up to 45 lines or 3200 chars)
  const headerLines: string[] = [];
  let headerChars = 0;
  for (let i = 0; i < Math.min(45, lines.length); i++) {
    if (headerChars + lines[i].length > 3200) break;
    headerLines.push(lines[i]);
    headerChars += lines[i].length + 1;
  }
  const headerContext = headerLines.join('\n');

  const scriptKind = getScriptKindForPath(filePath);
  if (scriptKind) {
    try {
      const sf = ts.createSourceFile(filePath, normalized, ts.ScriptTarget.Latest, true, scriptKind);
      interface DeclBlock {
        label: string;
        startLine: number;
        endLine: number;
        text: string;
      }

      const blocks: DeclBlock[] = [];
      for (const stmt of sf.statements) {
        if (ts.isImportDeclaration(stmt)) continue;
        const startPos = stmt.getStart(sf);
        const endPos = stmt.getEnd();
        const startLC = sf.getLineAndCharacterOfPosition(startPos);
        const endLC = sf.getLineAndCharacterOfPosition(endPos);
        const startLine = startLC.line + 1;
        const endLine = endLC.line + 1;
        const text = lines.slice(startLine - 1, endLine).join('\n');
        if (text.trim().length < 40) continue;
        blocks.push({
          label: getDeclarationLabel(stmt),
          startLine,
          endLine,
          text,
        });
      }

      if (blocks.length > 0) {
        const seed = Math.abs(Math.floor(options?.focusSeed ?? 0));
        // Prefer blocks that fit comfortably; if top block is an enormous React component (>maxWindowChars),
        // carve a clean window inside it rotating by seed.
        const fittingBlocks = blocks.filter((b) => b.text.length <= maxWindowChars);
        if (fittingBlocks.length > 0) {
          const startIdx = seed % fittingBlocks.length;
          const chosen: DeclBlock[] = [];
          let runningChars = 0;
          for (let offset = 0; offset < fittingBlocks.length; offset++) {
            const b = fittingBlocks[(startIdx + offset) % fittingBlocks.length];
            if (chosen.length > 0 && runningChars + b.text.length + 2 > maxWindowChars) break;
            chosen.push(b);
            runningChars += b.text.length + 2;
            if (chosen.length >= 4) break;
          }
          // Sort chosen in file line order for coherent slice if contiguous, or join distinctly
          chosen.sort((a, b) => a.startLine - b.startLine);
          return {
            strategy: 'ast-sections',
            headerContext,
            targetSlice: chosen.map((c) => c.text).join('\n\n'),
            startLine: chosen[0].startLine,
            endLine: chosen[chosen.length - 1].endLine,
            totalLines,
            sectionLabels: chosen.map((c) => `${c.label} (L${c.startLine}-L${c.endLine})`),
          };
        }

        // Single huge block (e.g. a 3,000-line component function): pick a clean line window inside it
        const giant = blocks.sort((a, b) => b.text.length - a.text.length)[0];
        const giantLines = lines.slice(giant.startLine - 1, giant.endLine);
        const windowCount = Math.max(1, Math.ceil(giant.text.length / maxWindowChars));
        const bucket = seed % windowCount;
        const approxLinesPerBucket = Math.max(80, Math.floor(giantLines.length / windowCount));
        const localStart = bucket * approxLinesPerBucket;
        const sliceLines: string[] = [];
        let acc = 0;
        for (let i = localStart; i < giantLines.length; i++) {
          if (acc + giantLines[i].length + 1 > maxWindowChars && sliceLines.length > 20) break;
          sliceLines.push(giantLines[i]);
          acc += giantLines[i].length + 1;
        }
        const absStart = giant.startLine + localStart;
        const absEnd = absStart + sliceLines.length - 1;
        return {
          strategy: 'ast-sections',
          headerContext,
          targetSlice: sliceLines.join('\n'),
          startLine: absStart,
          endLine: absEnd,
          totalLines,
          sectionLabels: [`${giant.label} [window L${absStart}-L${absEnd}]`],
        };
      }
    } catch {
      // Fall back to line-bounded chunk window
    }
  }

  // Fallback line-bounded chunk window
  const approxWindows = Math.max(1, Math.ceil(normalized.length / maxWindowChars));
  const bucket = Math.abs(Math.floor(options?.focusSeed ?? 0)) % approxWindows;
  const approxLinesPerBucket = Math.max(60, Math.floor(totalLines / approxWindows));
  const startIdx = Math.min(Math.max(0, bucket * approxLinesPerBucket), Math.max(0, totalLines - 1));
  const sliceLines: string[] = [];
  let chars = 0;
  for (let i = startIdx; i < lines.length; i++) {
    if (chars + lines[i].length + 1 > maxWindowChars && sliceLines.length > 20) break;
    sliceLines.push(lines[i]);
    chars += lines[i].length + 1;
  }

  return {
    strategy: 'chunk-window',
    headerContext,
    targetSlice: sliceLines.join('\n'),
    startLine: startIdx + 1,
    endLine: startIdx + sliceLines.length,
    totalLines,
    sectionLabels: [`Lines ${startIdx + 1}-${startIdx + sliceLines.length}`],
  };
}

/**
 * Counts non-overlapping exact occurrences of `needle` inside `haystack`.
 */
function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    count++;
    pos = idx + needle.length;
  }
  return count;
}

function findUniqueTrimmedLineSpan(
  haystack: string,
  needle: string
): { startOffset: number; endOffset: number; matchCount: number } {
  const rawNeedleLines = needle.split('\n');
  while (rawNeedleLines.length > 0 && rawNeedleLines[0].trim() === '') rawNeedleLines.shift();
  while (rawNeedleLines.length > 0 && rawNeedleLines[rawNeedleLines.length - 1].trim() === '') rawNeedleLines.pop();

  const nonEmptyNeedleChars = rawNeedleLines.reduce((acc, l) => acc + l.trim().length, 0);
  if (rawNeedleLines.length === 0 || (rawNeedleLines.length < 2 && nonEmptyNeedleChars < 16)) {
    return { startOffset: -1, endOffset: -1, matchCount: 0 };
  }

  const hayLines = haystack.split('\n');
  if (rawNeedleLines.length > hayLines.length) {
    return { startOffset: -1, endOffset: -1, matchCount: 0 };
  }

  const normalizedNeedle = rawNeedleLines.map((l) => l.trim());
  const normalizedHay = hayLines.map((l) => l.trim());
  const matchedStarts: number[] = [];

  for (let start = 0; start <= normalizedHay.length - normalizedNeedle.length; start++) {
    let allEqual = true;
    for (let j = 0; j < normalizedNeedle.length; j++) {
      if (normalizedHay[start + j] !== normalizedNeedle[j]) {
        allEqual = false;
        break;
      }
    }
    if (allEqual) {
      matchedStarts.push(start);
      if (matchedStarts.length > 1) {
        return { startOffset: -1, endOffset: -1, matchCount: matchedStarts.length };
      }
    }
  }

  if (matchedStarts.length === 0) {
    const needleNonEmpty = normalizedNeedle.filter((l) => l.length > 0);
    const totalNeedleChars = needleNonEmpty.reduce((acc, l) => acc + l.length, 0);
    if (needleNonEmpty.length >= 2 && totalNeedleChars >= 24) {
      const hayNonEmptyIndices: number[] = [];
      for (let i = 0; i < normalizedHay.length; i++) {
        if (normalizedHay[i].length > 0) hayNonEmptyIndices.push(i);
      }

      const compactMatches: Array<{ startLine: number; endLine: number }> = [];
      for (let k = 0; k <= hayNonEmptyIndices.length - needleNonEmpty.length; k++) {
        let allEqual = true;
        for (let j = 0; j < needleNonEmpty.length; j++) {
          if (normalizedHay[hayNonEmptyIndices[k + j]] !== needleNonEmpty[j]) {
            allEqual = false;
            break;
          }
        }
        if (allEqual) {
          compactMatches.push({
            startLine: hayNonEmptyIndices[k],
            endLine: hayNonEmptyIndices[k + needleNonEmpty.length - 1],
          });
          if (compactMatches.length > 1) {
            return { startOffset: -1, endOffset: -1, matchCount: compactMatches.length };
          }
        }
      }

      if (compactMatches.length === 1) {
        const { startLine, endLine } = compactMatches[0];
        let startOffset = 0;
        for (let i = 0; i < startLine; i++) {
          startOffset += hayLines[i].length + 1;
        }
        let endOffset = startOffset;
        for (let i = startLine; i <= endLine; i++) {
          endOffset += hayLines[i].length + (i < endLine ? 1 : 0);
        }
        return { startOffset, endOffset, matchCount: 1 };
      }
    }
  }

  if (matchedStarts.length !== 1) {
    return { startOffset: -1, endOffset: -1, matchCount: matchedStarts.length };
  }

  const matchLineStart = matchedStarts[0];
  const matchLineEnd = matchLineStart + normalizedNeedle.length - 1;

  let startOffset = 0;
  for (let i = 0; i < matchLineStart; i++) {
    startOffset += hayLines[i].length + 1;
  }
  let endOffset = startOffset;
  for (let i = matchLineStart; i <= matchLineEnd; i++) {
    endOffset += hayLines[i].length + (i < matchLineEnd ? 1 : 0);
  }

  return { startOffset, endOffset, matchCount: 1 };
}

/**
 * Deterministically validates and applies exact search/replace patch hunks.
 * Supports exact match primary + strict unique (count===1) line-trimmed fallback for whitespace variance.
 * Fails closed on ambiguous (>1 match) or unmatched hunks so files caanot be half-corrupted.
 */
export function applySurgicalPatches(
  originalCode: string,
  hunks: SurgicalPatchHunk[]
): SurgicalPatchResult {
  if (!Array.isArray(hunks) || hunks.length === 0) {
    return {
      ok: false,
      patchedCode: originalCode,
      appliedCount: 0,
      skippedNoOps: 0,
      failedReasons: ['No surgical patch hunks provided.'],
    };
  }

  const usesCrlf = originalCode.includes('\r\n') && !originalCode.replace(/\r\n/g, '').includes('\r');
  let working = originalCode.replace(/\r\n/g, '\n');
  let appliedCount = 0;
  let skippedNoOps = 0;
  const failedReasons: string[] = [];

  for (let i = 0; i < hunks.length; i++) {
    const hunk = hunks[i];
    if (!hunk || typeof hunk.searchBlock !== 'string' || typeof hunk.replaceBlock !== 'string') {
      failedReasons.push(`Hunk #${i + 1}: invalid searchBlock/replaceBlock types.`);
      continue;
    }

    const search = hunk.searchBlock.replace(/\r\n/g, '\n');
    const replace = hunk.replaceBlock.replace(/\r\n/g, '\n');

    if (search.trim().length < 8) {
      failedReasons.push(`Hunk #${i + 1}: searchBlock too short (<8 non-whitespace chars); ambiguous match risk.`);
      continue;
    }

    if (search.trim() === replace.trim() && search === replace) {
      skippedNoOps++;
      continue;
    }

    const occurrences = countOccurrences(working, search);
    if (occurrences === 1) {
      const idx = working.indexOf(search);
      working = working.slice(0, idx) + replace + working.slice(idx + search.length);
      appliedCount++;
      continue;
    }
    if (occurrences > 1) {
      failedReasons.push(`Hunk #${i + 1}: searchBlock matched ${occurrences} times (must be unique).`);
      continue;
    }

    // Fallback 1: exact match after trimming accidental leading/trailing empty lines
    const edgeTrimmedSearch = search.replace(/^\n+|\n+$/g, '');
    if (edgeTrimmedSearch && edgeTrimmedSearch !== search && countOccurrences(working, edgeTrimmedSearch) === 1) {
      const edgeTrimmedReplace = replace.replace(/^\n+|\n+$/g, '');
      const idx = working.indexOf(edgeTrimmedSearch);
      working = working.slice(0, idx) + edgeTrimmedReplace + working.slice(idx + edgeTrimmedSearch.length);
      appliedCount++;
      continue;
    }

    // Fallback 2: strict unique line-trimmed sequence match (handles indent/trailing-space drift safely)
    const span = findUniqueTrimmedLineSpan(working, search);
    if (span.matchCount === 1 && span.startOffset >= 0 && span.endOffset >= span.startOffset) {
      const cleanReplace = replace.replace(/^\n+|\n+$/g, '');
      if (working.slice(span.startOffset, span.endOffset) === cleanReplace) {
        skippedNoOps++;
        continue;
      }
      working = working.slice(0, span.startOffset) + cleanReplace + working.slice(span.endOffset);
      appliedCount++;
      continue;
    }

    if (span.matchCount > 1) {
      failedReasons.push(`Hunk #${i + 1}: searchBlock matched ${span.matchCount} times (must be unique).`);
    } else {
      failedReasons.push(`Hunk #${i + 1}: searchBlock did not match target file verbatim.`);
    }
  }

  if (failedReasons.length > 0 || appliedCount === 0) {
    return {
      ok: false,
      patchedCode: originalCode,
      appliedCount: 0,
      skippedNoOps,
      failedReasons:
        failedReasons.length > 0 ? failedReasons : ['All surgical hunks were identical no-ops.'],
    };
  }

  const finalCode = usesCrlf ? working.replace(/\n/g, '\r\n') : working;
  return {
    ok: true,
    patchedCode: finalCode,
    appliedCount,
    skippedNoOps,
    failedReasons: [],
  };
}

/**
 * Escapes raw unescaped control characters (newlines, carriage returns, tabs)
 * that appear inside JSON string literals when an LLM embeds multi-line code directly,
 * and strips illegal trailing commas before `}` or `]` outside strings.
 */
function repairJsonCandidate(jsonCandidate: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < jsonCandidate.length; i++) {
    const ch = jsonCandidate[i];
    if (!inString) {
      if (ch === '"') {
        inString = true;
        out += ch;
        continue;
      }
      if (ch === ',') {
        let lookahead = i + 1;
        while (lookahead < jsonCandidate.length && /\s/.test(jsonCandidate[lookahead])) {
          lookahead++;
        }
        const nextCh = jsonCandidate[lookahead];
        if (nextCh === '}' || nextCh === ']') {
          continue; // Drop trailing comma outside string
        }
      }
      out += ch;
      continue;
    }

    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }

    if (ch === '\n') {
      out += '\\n';
      continue;
    }
    if (ch === '\r') {
      out += '\\r';
      continue;
    }
    if (ch === '\t') {
      out += '\\t';
      continue;
    }

    out += ch;
  }

  return out;
}

/**
 * Normalizes literal escaped control sequences (such as `\n`, `\r\n`, `\t`) inside code strings
 * when an LLM emitted escaped newlines instead of actual newline characters in JSON string values.
 */
export function normalizeEscapedNewlines(text: string): string {
  if (!text || typeof text !== 'string') return text;
  if (!text.includes('\\n')) return text;

  const actualNewlines = (text.match(/\n/g) || []).length;
  const escapedNewlines = (text.match(/\\n/g) || []).length;

  if (escapedNewlines > 0 && (actualNewlines <= 1 || escapedNewlines > actualNewlines * 2)) {
    return text
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t');
  }
  return text;
}

function normalizeParsedLlmPayload(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...obj };
  if (typeof result.proposedCode === 'string') {
    result.proposedCode = normalizeEscapedNewlines(result.proposedCode);
  }
  if (Array.isArray(result.patches)) {
    result.patches = result.patches.map((p) => {
      if (p && typeof p === 'object') {
        const patch = { ...(p as Record<string, unknown>) };
        if (typeof patch.searchBlock === 'string') {
          patch.searchBlock = normalizeEscapedNewlines(patch.searchBlock);
        }
        if (typeof patch.replaceBlock === 'string') {
          patch.replaceBlock = normalizeEscapedNewlines(patch.replaceBlock);
        }
        return patch;
      }
      return p;
    });
  }
  return result;
}

function tryParseJsonObject(candidate: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    try {
      const repaired = repairJsonCandidate(candidate);
      const parsed = JSON.parse(repaired);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function tryRecoverLooseProposalJson(candidate: string): Record<string, unknown> | null {
  const analysisMatch = candidate.match(/"analysis"\s*:\s*"((?:\\[\s\S]|[^"\\])*)"/);
  const riskMatch = candidate.match(/"riskScore"\s*:\s*(\d+(?:\.\d+)?)/);

  // Case 1: Model emitted backtick or triple-quoted block for proposedCode
  const fencedPropMatch = candidate.match(/"proposedCode"\s*:\s*(?:"""|```[a-z]*\n?)([\s\S]*?)(?:"""|```)/);
  if (fencedPropMatch && fencedPropMatch[1].trim().length > 10) {
    return {
      analysis: analysisMatch ? analysisMatch[1].replace(/\\n/g, '\n') : 'Recovered code mutation.',
      proposedCode: normalizeEscapedNewlines(fencedPropMatch[1].trim()),
      riskScore: riskMatch ? Number(riskMatch[1]) : 4,
      affectedFiles: [],
    };
  }

  // Case 2: JSON was slightly truncated near end (e.g. missing closing brace/quote on proposedCode)
  const propStartMatch = candidate.match(/"proposedCode"\s*:\s*"/);
  if (propStartMatch && propStartMatch.index !== undefined) {
    const startIdx = propStartMatch.index + propStartMatch[0].length;
    let tail = candidate.slice(startIdx);
    const nextFieldIdx = tail.search(/",\s*"(?:riskScore|affectedFiles|newFiles)"/);
    if (nextFieldIdx > 10) {
      tail = tail.slice(0, nextFieldIdx);
    } else {
      tail = tail.replace(/"\s*,?\s*\}?\s*$/, '');
    }
    const unescaped = tail
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .trim();
    if (unescaped.length > 15 && !unescaped.endsWith('\\')) {
      return {
        analysis: analysisMatch ? analysisMatch[1].replace(/\\n/g, '\n') : 'Recovered code mutation.',
        proposedCode: normalizeEscapedNewlines(unescaped),
        riskScore: riskMatch ? Number(riskMatch[1]) : 4,
        affectedFiles: [],
      };
    }
  }

  return null;
}

/**
 * Safely parses LLM JSON output that may contain <think> reasoning tags, fenced blocks,
 * conversational wrappers, trailing commas, or raw multi-line newlines inside JSON strings.
 */
export function parseLlmJsonResponse(rawText: string): Record<string, unknown> | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = stripThinkingTags(rawText);
  if (!trimmed) return null;

  const direct = tryParseJsonObject(trimmed);
  if (direct) return normalizeParsedLlmPayload(direct);

  const fenceMatch = trimmed.match(/```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i);
  if (fenceMatch) {
    const fromFence = tryParseJsonObject(fenceMatch[1].trim());
    if (fromFence) return normalizeParsedLlmPayload(fromFence);
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const fromBraces = tryParseJsonObject(trimmed.slice(firstBrace, lastBrace + 1));
    if (fromBraces) return normalizeParsedLlmPayload(fromBraces);
  }

  const recovered = tryRecoverLooseProposalJson(trimmed);
  if (recovered) return normalizeParsedLlmPayload(recovered);

  return null;
}
