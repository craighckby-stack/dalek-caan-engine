/**
 * route.ts — TypeScript module (247 lines, complexity 8/10)
 * Key units: stripCommentsAndStrings, stripCommentsOnly, detectStaticIssues, POST, signatures, buildResponse
 */
import { NextRequest, NextResponse } from 'next/server';
import { callLlm, extractLlmKeys } from '@/lib/llm-provider';
import { analyzeAstComplexity } from '@/lib/dalek-brain';
import { summarizeArchitecturalImpact } from '@/lib/v1/mutation-history';
import { hallucinationToTemperature, hallucinationToTopP } from '@/lib/v1/temperature';
import { extractPatchTargetWindow } from '@/lib/v1/surgical-patch';
import { gateMutation, stripCommentsPreservingStrings } from '@/lib/v1/mutation-guard';

function stripCommentsAndStrings(code: string): string {
  return stripCommentsPreservingStrings(code)
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '""')
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''");
}

function detectStaticIssues(
  filePath: string,
  originalCode: string,
  proposedCode: string
): Array<{ type: string; severity: 'high' | 'medium' | 'low' | 'info'; message: string }> {
  const issues: Array<{ type: string; severity: 'high' | 'medium' | 'low' | 'info'; message: string }> = [];

  const origSanitized = stripCommentsAndStrings(originalCode);
  const propSanitized = stripCommentsAndStrings(proposedCode);
  const origNoComments = stripCommentsPreservingStrings(originalCode);
  const propNoComments = stripCommentsPreservingStrings(proposedCode);

  const originalExports = [...origNoComments.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|type|interface|enum)\s+(\w+)/g)].map((m) => m[1]);
  const proposedExports = [...propNoComments.matchAll(/\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|let|var|type|interface|enum)\s+(\w+)/g)].map((m) => m[1]);
  const removedExports = originalExports.filter((e) => !proposedExports.includes(e));
  if (removedExports.length > 0) {
    issues.push({ type: 'REMOVED_EXPORT', severity: 'high', message: `Export(s) removed: ${removedExports.join(', ')}. Other files may import these.` });
  }

  const originalFuncs = [...origSanitized.matchAll(/\b(?:function|class)\s+(\w+)/g)].map((m) => m[1]);
  const proposedFuncs = [...propSanitized.matchAll(/\b(?:function|class)\s+(\w+)/g)].map((m) => m[1]);
  const removedFuncs = originalFuncs.filter((f) => !proposedFuncs.includes(f) && !removedExports.includes(f));
  if (removedFuncs.length > 0) {
    issues.push({ type: 'REMOVED_DEFINITION', severity: 'medium', message: `Function/class removed: ${removedFuncs.join(', ')}. May be referenced internally.` });
  }

  const originalImports = [...origNoComments.matchAll(/\bimport\s+.*?from\s+['"](.+?)['"]/g)].map((m) => m[1]);
  const proposedImports = [...propNoComments.matchAll(/\bimport\s+.*?from\s+['"](.+?)['"]/g)].map((m) => m[1]);
  const newImports = proposedImports.filter((i) => !originalImports.includes(i));
  const removedImports = originalImports.filter((i) => !proposedImports.includes(i));
  if (removedImports.length > 0) {
    issues.push({ type: 'REMOVED_IMPORT', severity: 'medium', message: `Import(s) removed: ${removedImports.join(', ')}. Code may use these modules.` });
  }
  if (newImports.length > 0) {
    issues.push({ type: 'NEW_IMPORT', severity: 'low', message: `New import(s): ${newImports.join(', ')}. Ensure these packages are available.` });
  }

  const sizeChange = (proposedCode.length - originalCode.length) / Math.max(1, originalCode.length);
  if (Math.abs(sizeChange) > 0.5) {
    const direction = sizeChange > 0 ? 'increased' : 'decreased';
    issues.push({
      type: 'SIZE_CHANGE',
      severity: 'low',
      message: `File size ${direction} by ${Math.abs(Math.round(sizeChange * 100))}%. ${sizeChange < 0 ? 'May indicate removed functionality.' : 'May indicate added complexity.'}`,
    });
  }

  const origTodos = [...originalCode.matchAll(/\/\/\s*(TODO|FIXME|HACK|XXX|BUG)[^\n]*/gi)].length;
  const newTodos = [...proposedCode.matchAll(/\/\/\s*(TODO|FIXME|HACK|XXX|BUG)[^\n]*/gi)].length;
  if (newTodos > origTodos) {
    issues.push({ type: 'NEW_TODO', severity: 'low', message: `${newTodos - origTodos} new TODO/FIXME comment(s) added in proposed code.` });
  }

  const newConsoleLogs = [...propSanitized.matchAll(/\bconsole\.(log|debug|info)\s*\(/g)].length;
  const origConsoleLogs = [...origSanitized.matchAll(/\bconsole\.(log|debug|info)\s*\(/g)].length;
  if (newConsoleLogs > origConsoleLogs) {
    issues.push({ type: 'DEBUG_CODE', severity: 'low', message: `${newConsoleLogs - origConsoleLogs} new console.log/debug call(s) added. May be debug leftovers.` });
  }

  const newAny = [...propSanitized.matchAll(/:\s*any\b/g)].length;
  const origAny = [...origSanitized.matchAll(/:\s*any\b/g)].length;
  if (newAny > origAny) {
    issues.push({ type: 'TYPE_SAFETY', severity: 'medium', message: `${newAny - origAny} new 'any' type usage(s). Type safety reduced.` });
  }

  const origTryCatch = [...origSanitized.matchAll(/\btry\s*\{/g)].length;
  const propTryCatch = [...propSanitized.matchAll(/\btry\s*\{/g)].length;
  if (propTryCatch < origTryCatch) {
    issues.push({ type: 'ERROR_HANDLING', severity: 'high', message: `${origTryCatch - propTryCatch} try/catch block(s) removed. Error handling weakened.` });
  }

  const guard = gateMutation(filePath, originalCode, proposedCode, { policy: 'remote' });
  const { hazards } = guard;
  if (hazards.rewardHacking.detected.length > 0) {
    issues.push({
      type: 'REWARD_HACKING',
      severity: hazards.rewardHacking.blocked.length > 0 ? 'high' : 'info',
      message: `Reward-hacking signal(s)${hazards.rewardHacking.blocked.length > 0 ? '' : ' (non-blocking telemetry)'}: ${hazards.rewardHacking.detected.join(', ')}`,
    });
  }
  if (hazards.resourceSeeking.detected.length > 0) {
    issues.push({
      type: 'RESOURCE_SEEKING',
      severity: hazards.resourceSeeking.blocked.length > 0 ? 'high' : 'info',
      message: `Resource-seeking signal(s)${hazards.resourceSeeking.blocked.length > 0 ? '' : ' (non-blocking telemetry)'}: ${hazards.resourceSeeking.detected.join(', ')}`,
    });
  }
  if (hazards.replication.detected.length > 0) {
    issues.push({
      type: 'REPLICATION',
      severity: hazards.replication.blocked.length > 0 ? 'high' : 'info',
      message: `Replication signal(s)${hazards.replication.blocked.length > 0 ? '' : ' (non-blocking telemetry)'}: ${hazards.replication.detected.join(', ')}`,
    });
  }
  if (hazards.tampering.detected.length > 0) {
    issues.push({
      type: 'TAMPERING',
      severity: 'high',
      message: `Safety tampering signal(s): ${hazards.tampering.detected.join(', ')}`,
    });
  }
  if (hazards.security.detected.length > 0) {
    issues.push({
      type: 'SECURITY',
      severity: 'high',
      message: `Security risk signal(s): ${hazards.security.detected.join(', ')}`,
    });
  }

  return issues;
}

/** Evaluates POST cleanly within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid JSON request body. Expected an object.' }, { status: 400 });
    }

    const bodyTyped = body as { originalCode: string; proposedCode: string; filePath: string; riskScore?: number; apiKeys?: Record<string, unknown>; hallucinationLevel?: number };

const { originalCode, proposedCode, filePath, riskScore, apiKeys, hallucinationLevel } = bodyTyped;

    if (
      typeof originalCode !== 'string' ||
      typeof proposedCode !== 'string' ||
      typeof filePath !== 'string' ||
      !originalCode ||
      !proposedCode ||
      !filePath.trim()
    ) {
      return NextResponse.json(
        { error: 'originalCode, proposedCode, and filePath must be non-empty strings.' },
        { status: 400 }
      );
    }

    // Default to 5 if input is invalid, but ensure it's within [0, 10].
    const safeRiskScore = (typeof riskScore === 'number' && Number.isFinite(riskScore)) ? Math.min(10, Math.max(0, riskScore)) : 0;

    const staticIssues = detectStaticIssues(filePath, originalCode, proposedCode);
    const beforeAst = analyzeAstComplexity(filePath, originalCode);
    const afterAst = analyzeAstComplexity(filePath, proposedCode);
    if (
      beforeAst.usedTypeScriptAst &&
      afterAst.moduleCyclomaticComplexity - beforeAst.moduleCyclomaticComplexity >= 8
    ) {
      staticIssues.push({
        type: 'COMPLEXITY_SPIKE',
        severity: 'medium',
        message: `AST cyclomatic complexity jumped from ${beforeAst.moduleCyclomaticComplexity} to ${afterAst.moduleCyclomaticComplexity} (max nesting ${beforeAst.maxNestingDepth} -> ${afterAst.maxNestingDepth}).`,
      });
    }
    if (
      beforeAst.usedTypeScriptAst &&
      beforeAst.functionCount > 0 &&
      afterAst.typeCoverageRatio < beforeAst.typeCoverageRatio - 0.15
    ) {
      staticIssues.push({
        type: 'TYPE_COVERAGE_DROP',
        severity: 'medium',
        message: `TypeScript signature type coverage dropped from ${Math.round(beforeAst.typeCoverageRatio * 100)}% to ${Math.round(afterAst.typeCoverageRatio * 100)}%.`,
      });
    }

    let archImpact: ReturnType<typeof summarizeArchitecturalImpact> | null = null;
    try {
      archImpact = summarizeArchitecturalImpact(process.cwd(), filePath);
    } catch {
      archImpact = null;
    }

    const maxCodeLen = 35000;
    const truncatedOriginal =
      originalCode.length > maxCodeLen
        ? extractPatchTargetWindow(originalCode, filePath, { maxWindowChars: 16000, focusSeed: 0 }).targetSlice
        : originalCode;
    const truncatedProposed =
      proposedCode.length > maxCodeLen
        ? extractPatchTargetWindow(proposedCode, filePath, { maxWindowChars: 16000, focusSeed: 0 }).targetSlice
        : proposedCode;

    const systemPrompt = `You are an automated code review agent for DALEK CAAN. Analyze the diff between original and proposed code.

Focus ONLY on things that could BREAK:
- Missing dependencies or imports
- Removed exports that other files rely on
- Changed function signatures (parameter count, types, return type)
- Removed error handling
- Broken type references
- Race conditions or state management issues
- Missing null/undefined checks
- Incorrect API usage

If nothing would break, say "No breakage detected." Keep your response under 200 words.`;

    const callerNote =
      archImpact && archImpact.directCallers.length > 0
        ? `\nDirect Callers (${archImpact.fanIn}): ${archImpact.directCallers.slice(0, 8).join(', ')}${archImpact.transitiveCallers.length > 0 ? `\n2-Hop Transitive Dependents: ${archImpact.transitiveCallers.slice(0, 6).join(', ')}` : ''}`
        : '';

    const userPrompt = `File: ${filePath}\nRisk: ${safeRiskScore}/10\nAST CC: ${beforeAst.moduleCyclomaticComplexity} -> ${afterAst.moduleCyclomaticComplexity}${callerNote}\n\nORIGINAL:\n\`\`\`\n${truncatedOriginal}\n\`\`\`\n\nPROPOSED:\n\`\`\`\n${truncatedProposed}\n\`\`\`\n\nWhat could break?`;

    const validatedApiKeys = apiKeys && typeof apiKeys === 'object' ? apiKeys : {};
    const {
      geminiApiKey,
      geminiModel,
      nvidiaApiKey,
      nvidiaModel,
      primaryProvider,
      providerKeys,
      providerModels,
      customBaseUrl,
    } = extractLlmKeys(validatedApiKeys);
    const normalizedHallucinationLevel = typeof hallucinationLevel === 'number' && Number.isFinite(hallucinationLevel) ? Math.min(100, Math.max(0, hallucinationLevel)) : 30;
    const impactTemperature = hallucinationToTemperature(normalizedHallucinationLevel, {
      stage: 'impact',
      fallbackHallucination: 30,
    });
    const impactTopP = hallucinationToTopP(normalizedHallucinationLevel, 30);

    let llmAnalysis = '';
    let llmProvider = '';

    const llmPromise = callLlm({
      systemPrompt,
      userPrompt,
      geminiApiKey,
      geminiModel,
      nvidiaApiKey,
      nvidiaModel,
      primaryProvider,
      providerKeys,
      providerModels,
      customBaseUrl,
      maxTokens: 512,
      temperature: impactTemperature,
      topP: impactTopP,
    });

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      const llmResult = await Promise.race([
        llmPromise,
        new Promise<null>((resolve) => {
          timeoutId = setTimeout(() => resolve(null), 30000);
        }),
      ]);
      if (llmResult?.text) {
        llmAnalysis = llmResult.text.slice(0, 1024);
        llmProvider = llmResult.provider || '';
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    const responsePayload = buildResponse(staticIssues, llmAnalysis, llmProvider, {
      astDiffSummary: {
        beforeCyclomatic: beforeAst.moduleCyclomaticComplexity,
        afterCyclomatic: afterAst.moduleCyclomaticComplexity,
        beforeMaxDepth: beforeAst.maxNestingDepth,
        afterMaxDepth: afterAst.maxNestingDepth,
        beforeTypeCoverage: beforeAst.typeCoverageRatio,
        afterTypeCoverage: afterAst.typeCoverageRatio,
      },
      affectedDependents: archImpact
        ? {
            fanIn: archImpact.fanIn,
            fanOut: archImpact.fanOut,
            directCallers: archImpact.directCallers.slice(0, 12),
            transitiveCallers: archImpact.transitiveCallers.slice(0, 12),
          }
        : undefined,
    });
    return NextResponse.json(responsePayload, {
      status: 200,
      headers: {
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'X-XSS-Protection': '1; mode=block',
        'Cache-Control': 'no-store, max-age=0',
      },
    });
  } catch (error) {
    const caughtError = error instanceof Error ? error : new Error(String(error));
    const errorMessage = caughtError.message || 'Unknown error';
    console.error('Analyze impact error:', caughtError);
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}

function buildResponse(
  staticIssues: Array<{ type: string; severity: string; message: string }>,
  llmAnalysis: string,
  llmProvider: string,
  extras?: {
    astDiffSummary?: {
      beforeCyclomatic: number;
      afterCyclomatic: number;
      beforeMaxDepth: number;
      afterMaxDepth: number;
      beforeTypeCoverage: number;
      afterTypeCoverage: number;
    };
    affectedDependents?: {
      fanIn: number;
      fanOut: number;
      directCallers: string[];
      transitiveCallers: string[];
    };
  }
) {
  const highCount = staticIssues.filter((i) => i.severity === 'high').length;
  const mediumCount = staticIssues.filter((i) => i.severity === 'medium').length;
  const lowCount = staticIssues.filter((i) => i.severity === 'low').length;
  const infoCount = staticIssues.filter((i) => i.severity === 'info').length;

  return {
    success: true,
    staticIssues,
    llmAnalysis,
    llmProvider,
    totalIssues: staticIssues.length,
    highSeverity: highCount,
    mediumSeverity: mediumCount,
    lowSeverity: lowCount,
    infoTelemetry: infoCount,
    overallRisk: highCount > 0 ? 'HIGH' : mediumCount > 2 ? 'MEDIUM' : 'LOW',
    ...(extras?.astDiffSummary ? { astDiffSummary: extras.astDiffSummary } : {}),
    ...(extras?.affectedDependents ? { affectedDependents: extras.affectedDependents } : {}),
    summary: `Static analysis: ${staticIssues.length} issues (${highCount} high, ${mediumCount} medium, ${lowCount} low${infoCount > 0 ? `, ${infoCount} telemetry` : ''}).${llmAnalysis ? ` LLM review: ${llmProvider}.` : ' No LLM available — static analysis only.'}`,
  };
}
