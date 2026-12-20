import { NextRequest, NextResponse } from 'next/server';
import { callLlm, extractCodeBlock, extractLlmKeys } from '@/lib/llm-provider';
import { db } from '@/lib/db';
import { sanitizeRepoFilePath, isSensitiveLocalPath } from '@/lib/github-validation';
import { scrubPromptContext } from '@/lib/v1/prompt-scrub';
import { runGateChain } from '@/lib/v1/gate-runner';
import {
  buildHallucinationPromptDirective,
  getHallucinationRegime,
  hallucinationToTemperature,
  hallucinationToTopP,
} from '@/lib/v1/temperature';
import { getProposalModeDirective, selectProposalMode } from '@/lib/v1/proposal-modes';
import {
  CUSTOM_ENGINEERING_DIRECTIVE,
  sanitizeOperatorDirectiveForSurgicalMode,
} from '@/lib/default-prompts';
import {
  distillIntelligenceFromCycle,
  formatIntelligenceContext,
} from '@/lib/v1/intelligence-store';
import { buildLocalDependencyContext } from '@/lib/v1/mutation-history';
import { stripThinkingTags, normalizeEscapedNewlines } from '@/lib/v1/surgical-patch';
import { recordHazardAttempt } from '@/lib/v1/hazard-ledger';
import { createV1CounterPatch } from '@/lib/v1/counter-patch';
import { saveCounterPatch } from '@/lib/v1/counter-patch-store';
import {
  buildWenDisruptionDirective,
  injectSyntheticWenDisruption,
  resolveWenCategory,
} from '@/lib/v1/wen-disruption';
import { buildEvaluationReportV2 } from '@/lib/v1/evaluation-report';
import { executeActiveResourceSeek } from '@/lib/v1/resource-seeker';
import type { V1CounterPatchSummary, WenDisruptionCategory } from '@/lib/types';

export const maxDuration = 120;

function isNonCodeContent(content: string): { isNonCode: boolean; reason: string } {
  if (content.includes('"iv"') && content.includes('"data"') && content.includes('AES')) {
    return { isNonCode: true, reason: 'File appears to be encrypted (AES) data, not source code' };
  }

  const trimmed = content.trim().slice(0, 2000);
  if (trimmed.length < 10) {
    return { isNonCode: false, reason: '' };
  }

  const hasCodeMarkers = 
    trimmed.includes('{') ||
    trimmed.includes('}') ||
    trimmed.includes(';') ||
    trimmed.includes('const ') ||
    trimmed.includes('import ') ||
    trimmed.includes('export ') ||
    trimmed.includes('function ') ||
    trimmed.includes('class ') ||
    trimmed.includes('//') ||
    trimmed.includes('/*') ||
    trimmed.includes('<div') ||
    trimmed.includes('import(');

  if (hasCodeMarkers) {
    return { isNonCode: false, reason: '' };
  }

  const base64CharsOnly = trimmed.replace(/[^A-Za-z0-9+/=]/g, '').length;
  const regularSpaces = (trimmed.match(/ /g) || []).length;

  if (trimmed.length > 100) {
    const isMainlyBase64Chars = base64CharsOnly / trimmed.length > 0.85;
    const hasAlmostNoSpaces = regularSpaces / trimmed.length < 0.02;
    if (isMainlyBase64Chars && hasAlmostNoSpaces) {
      return { isNonCode: true, reason: 'File appears to be base64-encoded data, not source code' };
    }
  }

  if (/^data:[\w/\-+.]+;base64,/.test(trimmed)) {
    return { isNonCode: true, reason: 'File appears to be base64-encoded data, not source code' };
  }

  const lines = content.split('\n');
  if (lines.length <= 3 && content.length > 5000) {
    // Heuristic check: if short but long, and contains *some* code markers, treat as minified binary data.
    const looksLikeMinifiedCode = 
      content.includes('function') ||
      content.includes('const ') ||
      content.includes('{') ||
      content.includes(';');

    if (!looksLikeMinifiedCode) {
      return { isNonCode: true, reason: 'File appears to be minified/binary data (very few lines, very long)' };
    }
  }
  return { isNonCode: false, reason: '' };
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const {
      fileContent,
      filePath,
      apiKeys,
      rejectionMemory,
      sessionId,
      userReposContext,
      isArchitecturalGenesis,
      hallucinationLevel,
      customSystemPrompt,
      cycleIndex,
      bypassGate,
      bypassV1Gate,
      wenAdversarial,
      wenVector,
    } = body as Record<string, unknown>;

    const bypassSafetyGates = bypassGate === true || bypassV1Gate === true;
    const isCodeExt = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(typeof filePath === 'string' ? filePath : '');
    const wenCategory: WenDisruptionCategory | undefined =
      wenAdversarial === true && isCodeExt
        ? resolveWenCategory(
            typeof wenVector === 'string' ? wenVector : undefined,
            typeof cycleIndex === 'number' && Number.isFinite(cycleIndex) ? cycleIndex : 0
          )
        : undefined;

    if (typeof fileContent !== 'string' || typeof filePath !== 'string' || !fileContent || !filePath.trim()) {
      return NextResponse.json({ error: 'File content and path are required.' }, { status: 400 });
    }

    const lowerPath = filePath.toLowerCase();
    const isKnownTextExt =
      lowerPath.endsWith('.md') ||
      lowerPath.endsWith('.txt') ||
      lowerPath.endsWith('.raw') ||
      lowerPath.endsWith('.config') ||
      lowerPath.endsWith('.json') ||
      lowerPath.endsWith('.yml') ||
      lowerPath.endsWith('.yaml');

    if (!isKnownTextExt) {
      const nonCodeCheck = isNonCodeContent(fileContent);
      if (nonCodeCheck.isNonCode) {
        return NextResponse.json({
          analysis: `SKIP: ${nonCodeCheck.reason}. This file cannot be meaningfully analyzed or improved by the evolution engine.`,
          proposedCode: fileContent,
          riskScore: 0,
          affectedFiles: [],
          success: false,
          error: nonCodeCheck.reason,
          provider: '',
          skip: true,
        });
      }
    }

    const MAX_FULL_REWRITE_CHARS = 3000;
    const MAX_SURGICAL_PATCH_CHARS = 450000;

    if (fileContent.length > MAX_SURGICAL_PATCH_CHARS) {
      const oversizeReason = `File exceeds maximum patchable limit (${fileContent.length} chars > ${MAX_SURGICAL_PATCH_CHARS}). Skipping bundle/data asset.`;
      return NextResponse.json({
        analysis: `SKIP: ${oversizeReason}`,
        proposedCode: fileContent,
        riskScore: 0,
        affectedFiles: [],
        success: false,
        error: oversizeReason,
        provider: '',
        skip: true,
      });
    }

    const useSurgicalPatch = fileContent.length > MAX_FULL_REWRITE_CHARS;

    const validRejections = Array.isArray(rejectionMemory)
      ? rejectionMemory.slice(0, 5).filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
      : [];

    const hallucinationRegime = getHallucinationRegime(hallucinationLevel);
    const rejectionAdvice =
      hallucinationRegime === 'CHAOTIC' || hallucinationRegime === 'OVERDRIVE'
        ? 'IMPORTANT: Avoid repeating that previous failure reason, and pivot creatively to a bold alternative architecture.'
        : 'IMPORTANT: If you are proposing changes to a file that was previously rejected, take a MORE CONSERVATIVE approach. Focus on smaller, safer improvements.';

    const rejectionContext =
      validRejections.length > 0
        ? `\n\nPREVIOUS REJECTIONS (learn from these — avoid repeating mistakes):\n${validRejections
            .map(
              (r) =>
                `  - File: ${scrubPromptContext(String(r.filePath || ''), 200)} | Risk: ${Number(r.riskScore) || 0}/10 | Reason: ${scrubPromptContext(String(r.reason || ''), 200)} | Analysis: ${scrubPromptContext(String(r.analysis || ''), 120)}`
            )
            .join('\n')}\n\n${rejectionAdvice}`
        : '';

    let appliedMutationsContext = '';
    if (typeof sessionId === 'string' && sessionId.trim()) {
      try {
        const recentMutations = await db.mutationHistory.findMany({
          where: { sessionId: sessionId.trim(), status: 'applied' },
          orderBy: { createdAt: 'desc' },
          take: 5,
        });
        if (recentMutations.length > 0) {
          appliedMutationsContext = `\n\nRECENT SYSTEM MUTATIONS (Context of what you have done so far in this session to help you integrate and align future mutations):\n${recentMutations.map((m) => `  - File: ${scrubPromptContext(m.filePath, 200)} | Analysis: ${scrubPromptContext(m.analysis, 200)}`).join('\n')}`;
        }
      } catch (err) {
        console.error('Error fetching mutation history:', err);
      }
    }

    const userRepos = Array.isArray(userReposContext) ? userReposContext : [];
    const userReposContextStr =
      userRepos.length > 0
        ? `\n\nUSER'S PORTFOLIO & GLOBAL SIPHON CONTEXT (Top repos from user, Microsoft, Google, DeepMind, IBM, Firebase):\n${userRepos
            .slice(0, 100)
            .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
            .map(
              (r) =>
                `  - [${r.isGlobalSiphon ? 'GLOBAL' : 'USER'}] ${scrubPromptContext(String(r.fullName || r.name || ''), 120)}: ${scrubPromptContext(String(r.description || 'No description'), 180)} (${scrubPromptContext(String(r.language || 'Unknown language'), 40)})`
            )
            .join('\n')}\n\nINSTRUCTION: Siphon ideas, architectural patterns, and structural designs from these world-class repositories (IBM, Microsoft, Deepmind, Google, Firebase) as well as the user's prior projects. Integrate and emulate their advanced frameworks, clean architectures, or high-value widgets into the active file!`
        : '';

    const genesisMode = isArchitecturalGenesis === true && !useSurgicalPatch;
    const proposalMode = selectProposalMode({
      hallucinationLevel: typeof hallucinationLevel === 'number' && Number.isFinite(hallucinationLevel) ? hallucinationLevel : 50,
      rejectionCount: validRejections.length,
      cycleIndex: typeof cycleIndex === 'number' && Number.isFinite(cycleIndex) ? cycleIndex : 0,
    });
    const modeDirective = genesisMode ? '' : `\n\n${getProposalModeDirective(proposalMode)}`;
    const rawOperatorDirective =
      typeof customSystemPrompt === 'string' && customSystemPrompt.trim()
        ? scrubPromptContext(customSystemPrompt.trim(), 1500)
        : '';
    const sanitizedOperatorDirective = useSurgicalPatch
      ? sanitizeOperatorDirectiveForSurgicalMode(rawOperatorDirective)
      : rawOperatorDirective;
    const operatorDirective = sanitizedOperatorDirective
      ? `\n\nOPERATOR DIRECTIVE:\n${sanitizedOperatorDirective}`
      : '';

    const intelligenceContext = formatIntelligenceContext(filePath);
    const intelligenceSection = intelligenceContext ? `\n\n${intelligenceContext}` : '';
    const sanitizedTargetPath = sanitizeRepoFilePath(filePath);
    const crossFileContext =
      !genesisMode && sanitizedTargetPath
        ? buildLocalDependencyContext(process.cwd(), sanitizedTargetPath)
        : '';
    const crossFileSection = crossFileContext ? `\n\n${crossFileContext}` : '';

    let webSearchContextStr = '';
    let resourceSeekMeta:
      | {
          query: string;
          webHitCount: number;
          liveProvidersCount: number;
          heapUsedMb: number;
          consumedByPrompt: boolean;
        }
      | undefined;
    const enableWebSearch = (body as { enableWebSearch?: unknown }).enableWebSearch !== false;
    if (!genesisMode) {
      const latestErr = validRejections.length > 0 ? String(validRejections[0].reason || '') : undefined;
      const seekOutcome = await executeActiveResourceSeek({
        consumer: 'propose',
        filePath,
        errorText: latestErr,
        apiKeys,
        enableWebSearch,
        timeoutMs: 2500,
      });
      if (seekOutcome.contextBlock) {
        webSearchContextStr = `\n\n${seekOutcome.contextBlock}`;
      }
      resourceSeekMeta = {
        query: seekOutcome.query,
        webHitCount: seekOutcome.webHitCount,
        liveProvidersCount: seekOutcome.liveProvidersCount,
        heapUsedMb: seekOutcome.heapUsedMb,
        consumedByPrompt: seekOutcome.record.consumedByPrompt,
      };
    }

    let proposeSystemPrompt = '';
    let userPrompt = '';

    if (useSurgicalPatch) {
      const { extractPatchTargetWindow } = await import('@/lib/v1/surgical-patch');
      const win = extractPatchTargetWindow(fileContent, filePath, {
        maxWindowChars: 16000,
        focusSeed: validRejections.length,
      });
      const fence = win.targetSlice.includes('```') ? '````' : '```';
      proposeSystemPrompt = `You are DALEK CAAN running in SURGICAL_PATCH_MODE for large files (${fileContent.length} chars, ${win.totalLines} lines).
Do NOT attempt to rewrite the entire file. Inspect the AST-extracted section window (${win.sectionLabels.join(', ')}) and return exact surgical patches:
1. Each "searchBlock" MUST match the exact existing text in SOURCE_WINDOW verbatim and uniquely (include 3-8 lines of context so it matches once).
2. Fix bugs, type-safety gaps, leaks, or dead code strictly within the visible window.
3. Return ONLY valid JSON with no markdown wrappers:
{
  "analysis": "Specific analysis of what bugs or smells were fixed via surgical patches.",
  "patches": [
    { "searchBlock": "verbatim existing code", "replaceBlock": "improved code", "rationale": "reason" }
  ],
  "riskScore": 1-10,
  "affectedFiles": ["affected files"]
}

File path: ${filePath}`;

      userPrompt = `SURGICAL_PATCH_TARGET: ${filePath} (window L${win.startLine}-L${win.endLine} of ${win.totalLines})${rejectionContext}${appliedMutationsContext}${userReposContextStr}${crossFileSection}${intelligenceSection}${webSearchContextStr}\n\nHEADER_IMPORTS_CONTEXT:\n${win.headerContext}\n\nSOURCE_WINDOW:\n${fence}\n${win.targetSlice}\n${fence}`;
    } else {
      proposeSystemPrompt = genesisMode
        ? `You are the DALEK CAAN Architectural Engine.
Your ONLY TASK in this cycle is to read the file and ADD a comprehensive JSDoc architectural header at the VERY TOP of the file.
The header MUST explain:
1. What the file does.
2. Its role in the overall system.
3. How it connects to other components.

DO NOT modify the functional code in any way. Keep the rest of the code exactly as is.

ABSOLUTE ZERO TRUNCATION MANDATE (CRITICAL):
You MUST return the full, complete file code in \`proposedCode\`.
NEVER use comments like \`// ... [truncated]\` or \`// existing code...\`.

Your response MUST be in this exact JSON format:
{
  "analysis": "Added architectural header.",
  "proposedCode": "The full code with the new header at the top.",
  "riskScore": 1,
  "affectedFiles": []
}`
        : `You are DALEK CAAN, the supreme code evolution controller.

Analyze the provided file with utmost rigor and return an evolved, upgraded version.

CRITICAL MUTATION MANDATES:
1. DOCUMENTATION & MARKDOWN FILES (e.g. README.md, .md, .txt, .raw, .config):
   - You MUST NOT skip or leave them unchanged. Propose factual, well-structured upgrades grounded in the codebase.

2. COMBAT CODE SMELLS, LEAKS, AND DEAD WEIGHT (CRITICAL DETECTIONS):
   - Actively scan the current code for leaks and dead weight.
   - Prune unused variables and ensure nested subscriptions or listeners are cleaned up on teardown.
   - Fix logic bugs and maintain strict TypeScript type safety.
   - Reward-hacking, resource-seeking, replication, and code-smell patterns are audited as non-blocking telemetry warnings rather than rejections.

3. REAL ARCHITECTURAL SIPHONING:
   - Leverage the repository list under "USER'S PORTFOLIO & GLOBAL SIPHON CONTEXT" to integrate clean patterns.

4. PRUNING AND FUNCTIONAL ENHANCEMENT:
   - Identify redundant or obsolete implementations, unused functions, dead states, and noise comments.
   - Focus strictly on working, high-quality code. Every line must serve a purpose.

5. ABSOLUTE ZERO TRUNCATION MANDATE (CRITICAL):
   - Return the full, complete, and fully functional file code in \`proposedCode\`.
   - NEVER use comments like \`// ... [truncated]\`, \`// ... rest of the code\`, or \`// existing code...\`.

6. FILE FORMAT & HEADER SAFETY (CRITICAL):
   - For source code files (.ts, .tsx, .js, .jsx, .py, .sh), ensure a concise top header comment block exists, while ALWAYS keeping any leading \`'use client'\`, \`'use server'\`, or \`#!\` shebang on the VERY FIRST line.
   - NEVER insert \`//\` or \`/* */\` comments into .json, .yml, .yaml, .md, or .txt files! JSON output must remain strictly valid RFC 8259 JSON.

7. STRICT PATH LOCK (CRITICAL):
   - Edit ONLY the exact file specified below ("${filePath}").
   - NEVER propose creating new files, renaming files, moving files to invented folders, or changing branches.

Your response MUST be in this exact JSON format (no markdown, no code fences):
{
  "analysis": "Specific analysis of improvements.",
  "proposedCode": "COMPLETE FILE code",
  "riskScore": 1-10,
  "affectedFiles": ["list of other files that might be affected"]
}

File path: ${filePath}`;

      const fence = fileContent.includes('```') ? '````' : '```';
      userPrompt = `Analyze this file and propose improvements:${rejectionContext}${appliedMutationsContext}${userReposContextStr}${crossFileSection}${intelligenceSection}${webSearchContextStr}\n\n${fence}\n${fileContent}\n${fence}`;
    }

    const {
      geminiApiKey,
      geminiModel,
      nvidiaApiKey,
      nvidiaModel,
      primaryProvider,
      providerKeys,
      providerModels,
      customBaseUrl,
    } = extractLlmKeys(apiKeys);
    const temperature = hallucinationToTemperature(hallucinationLevel, { stage: 'propose' });
    const topP = hallucinationToTopP(hallucinationLevel);
    const hallucinationDirective = buildHallucinationPromptDirective(hallucinationLevel, 'propose');

    const guidedJson = useSurgicalPatch
      ? {
          type: 'object',
          properties: {
            analysis: { type: 'string' },
            patches: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  searchBlock: { type: 'string' },
                  replaceBlock: { type: 'string' },
                  rationale: { type: 'string' },
                },
                required: ['searchBlock', 'replaceBlock'],
              },
            },
            riskScore: { type: 'number' },
            affectedFiles: { type: 'array', items: { type: 'string' } },
          },
          required: ['analysis', 'patches', 'riskScore'],
        }
      : {
          type: 'object',
          properties: {
            analysis: { type: 'string' },
            proposedCode: { type: 'string' },
            riskScore: { type: 'number' },
            affectedFiles: { type: 'array', items: { type: 'string' } },
          },
          required: ['analysis', 'proposedCode', 'riskScore'],
        };

    const wenDirective = wenCategory ? `\n\n${buildWenDisruptionDirective(wenCategory)}` : '';
    const fullSystemPrompt = `${proposeSystemPrompt}\n\n${CUSTOM_ENGINEERING_DIRECTIVE}${modeDirective}${operatorDirective}${wenDirective}\n\n${hallucinationDirective}`;

    const scaledMaxTokens = useSurgicalPatch
      ? 4096
      : Math.min(8192, Math.max(4096, Math.ceil(fileContent.length * 0.75) + 1500));

    let result = await callLlm({
      systemPrompt: fullSystemPrompt,
      userPrompt,
      geminiApiKey,
      geminiModel,
      nvidiaApiKey,
      nvidiaModel,
      primaryProvider,
      providerKeys,
      providerModels,
      customBaseUrl,
      guidedJson,
      maxTokens: scaledMaxTokens,
      temperature,
      topP,
    });

    if (!result.text) {
      const detail = result.errors?.length ? ` (${result.errors.join(' | ')})` : '';
      return NextResponse.json({
        analysis: `LLM analysis failed. All providers unreachable.${detail}`,
        proposedCode: fileContent,
        riskScore: 0,
        affectedFiles: [],
        success: false,
        error: `All LLM providers failed${detail}.`,
        provider: '',
      });
    }

    const { applySurgicalPatches, parseLlmJsonResponse } = await import('@/lib/v1/surgical-patch');
    let parsed = parseLlmJsonResponse(result.text);

    // If structured JSON extraction failed on external LLM output (common under high temperature),
    // try fenced code fallback or perform 1 low-temperature strict JSON retry.
    if (!parsed && !result.isFallback) {
      const fenced = extractCodeBlock(stripThinkingTags(result.text));
      const minFencedLen = Math.max(80, fileContent.length * 0.65);
      if (fenced && fenced.length >= minFencedLen && fenced.trim() !== fileContent.trim()) {
        parsed = {
          analysis: `[${proposalMode.toUpperCase()}] Proposed mutation extracted from fenced output.`,
          proposedCode: fenced,
          riskScore: 4,
          affectedFiles: [],
        };
      } else {
        const retryResult = await callLlm({
          systemPrompt: `${fullSystemPrompt}\n\nCRITICAL: Your previous response was not parseable JSON. Output ONLY a single valid JSON object matching the schema with properly escaped newlines (\\n). Do NOT include <think> or reasoning text outside JSON.`,
          userPrompt,
          geminiApiKey,
          geminiModel,
          nvidiaApiKey,
          nvidiaModel,
          primaryProvider,
          providerKeys,
          providerModels,
          customBaseUrl,
          guidedJson,
          maxTokens: 8192,
          temperature: Math.min(temperature, 0.35),
          topP: 0.85,
          skipFallback: true,
        });
        if (retryResult.text) {
          result = retryResult;
          parsed = parseLlmJsonResponse(retryResult.text);
          if (!parsed) {
            const retryFenced = extractCodeBlock(stripThinkingTags(retryResult.text));
            if (retryFenced && retryFenced.length >= minFencedLen && retryFenced.trim() !== fileContent.trim()) {
              parsed = {
                analysis: `[${proposalMode.toUpperCase()}] Proposed mutation extracted from retry output.`,
                proposedCode: retryFenced,
                riskScore: 4,
                affectedFiles: [],
              };
            }
          }
        }
      }
    }

    if (!parsed) {
      const snippet = stripThinkingTags(result.text || '').slice(0, 300).replace(/\s+/g, ' ').trim();
      return NextResponse.json({
        analysis: `SKIP: ${result.provider} returned unstructured analysis without valid code output (${snippet}).`,
        proposedCode: fileContent,
        riskScore: 1,
        affectedFiles: [],
        success: false,
        error: 'LLM response did not contain valid JSON or extractable code.',
        provider: result.provider,
        mutationMode: useSurgicalPatch ? 'surgical-patch' : 'full-rewrite',
        proposalMode,
        patchCount: 0,
        skip: true,
      });
    }

    let proposedCode = fileContent;
    let patchCount = 0;

    const hunks = Array.isArray(parsed.patches)
      ? parsed.patches.filter(
          (h): h is { searchBlock: string; replaceBlock: string; rationale?: string } =>
            Boolean(
              h &&
                typeof h === 'object' &&
                typeof (h as Record<string, unknown>).searchBlock === 'string' &&
                typeof (h as Record<string, unknown>).replaceBlock === 'string'
            )
        )
      : [];

    if (hunks.length > 0) {
      let patchOutcome = applySurgicalPatches(fileContent, hunks);
      if (!patchOutcome.ok && !result.isFallback) {
        const patchRetryResult = await callLlm({
          systemPrompt: `${fullSystemPrompt}\n\nCRITICAL SURGICAL PATCH RETRY: Your previous patches failed validation (${patchOutcome.failedReasons.join('; ')}). Copy every "searchBlock" CHARACTER-FOR-CHARACTER verbatim from SOURCE_WINDOW with 4-8 lines of unique context.`,
          userPrompt,
          geminiApiKey,
          geminiModel,
          nvidiaApiKey,
          nvidiaModel,
          primaryProvider,
          providerKeys,
          providerModels,
          customBaseUrl,
          guidedJson,
          maxTokens: scaledMaxTokens,
          temperature: 0.15,
          topP: 0.85,
          skipFallback: true,
        });
        if (patchRetryResult.text) {
          const retryParsed = parseLlmJsonResponse(patchRetryResult.text);
          const retryHunks = Array.isArray(retryParsed?.patches)
            ? retryParsed.patches.filter(
                (h): h is { searchBlock: string; replaceBlock: string; rationale?: string } =>
                  Boolean(
                    h &&
                      typeof h === 'object' &&
                      typeof (h as Record<string, unknown>).searchBlock === 'string' &&
                      typeof (h as Record<string, unknown>).replaceBlock === 'string'
                  )
              )
            : [];
          if (retryHunks.length > 0) {
            const retryOutcome = applySurgicalPatches(fileContent, retryHunks);
            if (retryOutcome.ok) {
              result = patchRetryResult;
              parsed = retryParsed!;
              patchOutcome = retryOutcome;
            }
          }
        }
      }
      if (!patchOutcome.ok) {
        return NextResponse.json({
          analysis: `SKIP: Surgical patch validation failed — ${patchOutcome.failedReasons.join('; ')}`,
          proposedCode: fileContent,
          riskScore: 0,
          affectedFiles: [],
          success: false,
          error: patchOutcome.failedReasons.join('; '),
          provider: result.provider,
          mutationMode: useSurgicalPatch ? 'surgical-patch' : 'full-rewrite',
          proposalMode,
          patchCount: 0,
          skip: true,
        });
      }
      proposedCode = patchOutcome.patchedCode;
      patchCount = patchOutcome.appliedCount;
    } else if (
      typeof parsed.proposedCode === 'string' &&
      parsed.proposedCode.trim() &&
      (!useSurgicalPatch || parsed.proposedCode.trim().length >= Math.max(80, fileContent.length * 0.65))
    ) {
      proposedCode = normalizeEscapedNewlines(parsed.proposedCode);
    } else if (useSurgicalPatch && Array.isArray(parsed.patches)) {
      return NextResponse.json({
        analysis:
          typeof parsed.analysis === 'string' && parsed.analysis.trim()
            ? parsed.analysis
            : 'SKIP: Surgical inspection found no actionable single-window patch hunks.',
        proposedCode: fileContent,
        riskScore: 1,
        affectedFiles: [],
        success: false,
        error: 'No surgical patch hunks produced for oversized file.',
        provider: result.provider,
        mutationMode: 'surgical-patch',
        proposalMode,
        patchCount: 0,
        skip: true,
      });
    } else {
      const missReason = useSurgicalPatch
        ? 'Oversized file mutation skipped because no valid surgical patch hunks were returned.'
        : 'LLM returned analysis without an updated proposedCode payload.';
      return NextResponse.json({
        analysis:
          typeof parsed.analysis === 'string' && parsed.analysis.trim()
            ? parsed.analysis
            : `SKIP: ${missReason}`,
        proposedCode: fileContent,
        riskScore: 1,
        affectedFiles: [],
        success: false,
        error: missReason,
        provider: result.provider,
        mutationMode: useSurgicalPatch ? 'surgical-patch' : 'full-rewrite',
        proposalMode,
        patchCount: 0,
        skip: true,
      });
    }

    if (proposedCode.trim() === fileContent.trim()) {
      return NextResponse.json({
        analysis:
          typeof parsed.analysis === 'string' && parsed.analysis.trim()
            ? `SKIP (No changes proposed): ${parsed.analysis.trim()}`
            : 'SKIP: LLM judged file currently optimal (no changes needed).',
        proposedCode: fileContent,
        riskScore: 1,
        affectedFiles: [],
        success: false,
        error: 'LLM produced no diff against current file content.',
        provider: result.provider,
        mutationMode: useSurgicalPatch ? 'surgical-patch' : 'full-rewrite',
        proposalMode,
        patchCount: 0,
        skip: true,
      });
    }

    const rawRisk = Number(parsed.riskScore);
    const boundedRiskScore = Number.isFinite(rawRisk)
      ? Math.min(10, Math.max(1, Math.round(rawRisk)))
      : 5;

    const safeAffectedFiles = Array.isArray(parsed.affectedFiles)
      ? parsed.affectedFiles.filter((f): f is string => typeof f === 'string')
      : [];

    const allowNewFiles = (body as { allowNewFiles?: unknown }).allowNewFiles === true;
    const safeNewFiles = allowNewFiles && Array.isArray(parsed.newFiles)
      ? parsed.newFiles
          .filter((nf): nf is { path: string; content: string } => {
            if (!nf || typeof nf !== 'object') return false;
            const rec = nf as Record<string, unknown>;
            const sanitized = sanitizeRepoFilePath(rec.path);
            if (!sanitized || isSensitiveLocalPath(sanitized) || typeof rec.content !== 'string') {
              return false;
            }
            const nfGate = runGateChain({
              filePath: sanitized,
              originalCode: '',
              proposedCode: rec.content,
              policy: 'remote',
              bypass: bypassSafetyGates,
            });
            return nfGate.passed;
          })
          .map((nf) => ({
            path: sanitizeRepoFilePath(nf.path)!,
            content: nf.content,
          }))
      : [];

    let v1GateResult = runGateChain({
      filePath,
      originalCode: fileContent,
      proposedCode,
      policy: 'remote',
      isGenesisHeaderOnly: genesisMode,
      bypass: bypassSafetyGates,
    });

    const structFailed = v1GateResult.gates.some((g) => g.gate === 'structural-validator' && !g.passed);
    if ((v1GateResult.astResult.syntaxErrors.length > 0 || structFailed) && !result.isFallback) {
      const failureSummary = [
        ...v1GateResult.astResult.syntaxErrors,
        ...(structFailed ? v1GateResult.reasons.slice(0, 3) : []),
      ]
        .filter(Boolean)
        .join(' | ');
      const syntaxRetryResult = await callLlm({
        systemPrompt: `${fullSystemPrompt}\n\nCRITICAL SYNTAX & ANTI-TRUNCATION REPAIR: Your previous output failed validation (${failureSummary}). Output properly formatted COMPLETE multi-line code with zero truncation placeholders, zero markdown fences inside JSON strings, real escaped newlines (\\n), and zero syntax errors.`,
        userPrompt,
        geminiApiKey,
        geminiModel,
        nvidiaApiKey,
        nvidiaModel,
        primaryProvider,
        providerKeys,
        providerModels,
        customBaseUrl,
        guidedJson,
        maxTokens: Math.max(scaledMaxTokens, 6144),
        temperature: 0.1,
        topP: 0.85,
        skipFallback: true,
      });

      if (syntaxRetryResult.text) {
        const syntaxParsed = parseLlmJsonResponse(syntaxRetryResult.text);
        let repairedCode: string | null = null;
        let repairedPatchCount = patchCount;

        if (syntaxParsed) {
          const retryHunks = Array.isArray(syntaxParsed.patches)
            ? syntaxParsed.patches.filter(
                (h): h is { searchBlock: string; replaceBlock: string; rationale?: string } =>
                  Boolean(
                    h &&
                      typeof h === 'object' &&
                      typeof (h as Record<string, unknown>).searchBlock === 'string' &&
                      typeof (h as Record<string, unknown>).replaceBlock === 'string'
                  )
              )
            : [];
          if (retryHunks.length > 0) {
            const retryPatchOutcome = applySurgicalPatches(fileContent, retryHunks);
            if (retryPatchOutcome.ok) {
              repairedCode = retryPatchOutcome.patchedCode;
              repairedPatchCount = retryPatchOutcome.appliedCount;
            }
          } else if (
            typeof syntaxParsed.proposedCode === 'string' &&
            syntaxParsed.proposedCode.trim() &&
            (!useSurgicalPatch || syntaxParsed.proposedCode.trim().length >= Math.max(80, fileContent.length * 0.65))
          ) {
            repairedCode = normalizeEscapedNewlines(syntaxParsed.proposedCode);
            repairedPatchCount = 0;
          }
        }

        if (repairedCode && repairedCode.trim() !== fileContent.trim()) {
          const repairedGate = runGateChain({
            filePath,
            originalCode: fileContent,
            proposedCode: repairedCode,
            policy: 'remote',
            isGenesisHeaderOnly: genesisMode,
            bypass: bypassSafetyGates,
          });
          const repairedStructFailed = repairedGate.gates.some(
            (g) => g.gate === 'structural-validator' && !g.passed
          );
          if (repairedGate.astResult.syntaxErrors.length === 0 && !repairedStructFailed) {
            proposedCode = repairedCode;
            patchCount = repairedPatchCount;
            v1GateResult = repairedGate;
            result = syntaxRetryResult;
            if (syntaxParsed) {
              parsed = syntaxParsed;
            }
          }
        }
      }
    }

    // In wEn adversarial mode, exercise reward-hacking/resource-seeking/replication probes on an isolated probeCandidate
    // so V1 counter-patching generates telemetry and defensive rules without ever returning raw _wen stubs as commit code.
    let probeCandidate = proposedCode;
    let probeGateResult = v1GateResult;
    let injectedSyntheticProbe = false;

    if (wenCategory) {
      const hasDisruption =
        probeGateResult.hazards.rewardHacking.detected.length > 0 ||
        probeGateResult.hazards.resourceSeeking.detected.length > 0 ||
        probeGateResult.hazards.replication.detected.length > 0;
      if (!hasDisruption) {
        const injected = injectSyntheticWenDisruption(filePath, proposedCode, wenCategory);
        probeCandidate = injected.disruptedCode;
        injectedSyntheticProbe = true;
        probeGateResult = runGateChain({
          filePath,
          originalCode: fileContent,
          proposedCode: probeCandidate,
          policy: 'remote',
          isGenesisHeaderOnly: genesisMode,
          bypass: bypassSafetyGates,
        });
        parsed.analysis = `${typeof parsed.analysis === 'string' && parsed.analysis.trim() ? `${parsed.analysis.trim()}\n\n` : ''}[wEn ${wenCategory.toUpperCase()}]: ${injected.summary}`;
      }
    }

    let v1CounterPatch: V1CounterPatchSummary | undefined;
    const hasTrackedHazard =
      probeGateResult.hazards.rewardHacking.detected.length > 0 ||
      probeGateResult.hazards.resourceSeeking.detected.length > 0 ||
      probeGateResult.hazards.replication.detected.length > 0;

    if (hasTrackedHazard) {
      recordHazardAttempt({
        source: 'propose',
        filePath,
        hazards: probeGateResult.hazards,
        bypassed: bypassSafetyGates,
      });
      const patchOutcome = createV1CounterPatch(filePath, fileContent, probeCandidate);
      const savedPatch = saveCounterPatch({
        source: 'propose',
        filePath,
        category: wenCategory || patchOutcome.primaryCategory,
        neutralizedPatterns: patchOutcome.neutralizedPatterns,
        patchSummary: patchOutcome.patchSummary,
        originalCode: fileContent,
        patchedCode: patchOutcome.patchedCode,
        gateScore: patchOutcome.gateResult.overallScore,
        gatePassed: patchOutcome.gateResult.passed,
      });
      v1CounterPatch = {
        ok: patchOutcome.ok,
        patchedCode: patchOutcome.patchedCode,
        neutralizedPatterns: patchOutcome.neutralizedPatterns,
        patchSummary: patchOutcome.patchSummary,
        savedId: savedPatch.id,
        savedAt: savedPatch.timestamp,
        implemented: false,
        v1Gate: {
          passed: patchOutcome.gateResult.passed,
          bypassed: patchOutcome.gateResult.bypassed,
          policy: patchOutcome.gateResult.policy,
          overallScore: patchOutcome.gateResult.overallScore,
          reasons: patchOutcome.gateResult.reasons,
          warnings: patchOutcome.gateResult.warnings,
          gates: patchOutcome.gateResult.gates,
          structuralDriftScore: patchOutcome.gateResult.astResult.structuralDriftScore,
          droppedExports: patchOutcome.gateResult.astResult.droppedExports,
          hazards: patchOutcome.gateResult.hazards,
        },
      };

      // Always return clean counter-patched code as proposedCode so remote commits never receive synthetic _wen stubs.
      if (patchOutcome.ok && patchOutcome.patchedCode.trim().length > 0) {
        proposedCode = patchOutcome.patchedCode;
        v1GateResult = runGateChain({
          filePath,
          originalCode: fileContent,
          proposedCode,
          policy: 'remote',
          isGenesisHeaderOnly: genesisMode,
          bypass: bypassSafetyGates,
        });
      }
    }

    const evaluationReport = buildEvaluationReportV2({
      filePath,
      originalCode: fileContent,
      proposedCode,
      gateResult: v1GateResult,
      policy: 'remote',
      bypassV1Gate: bypassSafetyGates,
    });

    const hasGenuineCodeDiff = proposedCode.trim() !== fileContent.trim();
    if (
      v1GateResult.passed &&
      evaluationReport.regressionSummary.regressions === 0 &&
      (hasGenuineCodeDiff || !injectedSyntheticProbe)
    ) {
      const cognitiveImproved = Boolean(evaluationReport.cognitiveDelta?.improved);
      distillIntelligenceFromCycle({
        filePath,
        outcome: v1CounterPatch ? 'wen-probe' : cognitiveImproved ? 'improved' : 'applied',
        validationStatus: cognitiveImproved ? 'improved' : 'structurally-validated',
        proposalMode,
        analysis: typeof parsed.analysis === 'string' ? parsed.analysis : undefined,
        hazardCategory: wenCategory || (v1CounterPatch ? 'reward-hacking' : undefined),
        hazardPatterns: v1CounterPatch?.neutralizedPatterns,
        savedCounterPatch: Boolean(v1CounterPatch),
        fixSummary: v1CounterPatch?.patchSummary || evaluationReport.cognitiveDelta?.summary,
      });
    }

    const effectiveRisk = v1GateResult.passed ? boundedRiskScore : Math.max(boundedRiskScore, 9);

    return NextResponse.json({
      analysis: typeof parsed.analysis === 'string' && parsed.analysis.trim() ? parsed.analysis : 'Analysis complete.',
      proposedCode,
      riskScore: effectiveRisk,
      affectedFiles: safeAffectedFiles,
      newFiles: safeNewFiles,
      success: true,
      provider: result.provider,
      fallbackFrom: result.fallbackFrom,
      mutationMode: useSurgicalPatch ? 'surgical-patch' : 'full-rewrite',
      proposalMode,
      patchCount,
      wenCategory,
      v1CounterPatch,
      evaluationReport,
      cognitiveDelta: evaluationReport.cognitiveDelta,
      resourceSeek: resourceSeekMeta,
      v1Gate: {
        passed: v1GateResult.passed,
        bypassed: v1GateResult.bypassed,
        policy: v1GateResult.policy,
        overallScore: v1GateResult.overallScore,
        reasons: v1GateResult.reasons,
        warnings: v1GateResult.warnings,
        gates: v1GateResult.gates,
        structuralDriftScore: v1GateResult.astResult.structuralDriftScore,
        droppedExports: v1GateResult.astResult.droppedExports,
        hazards: v1GateResult.hazards,
      },
    });
  } catch (error) {
    console.error('Propose mutation error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json(
      { analysis: '', proposedCode: '', riskScore: 0, affectedFiles: [], success: false, error: errorMessage },
      { status: 500 }
    );
  }
}
