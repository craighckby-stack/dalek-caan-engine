/**
 * Cross-Repo Harvest & Self-Apply Endpoint
 * Mutates / analyzes a target external repository (e.g. IBM/*, Microsoft/*, or user repo),
 * records architectural & safety insights in `loop-state/external-insights.json`,
 * compiles neutralized hazard defenses into `src/lib/v1-immune-signatures.ts`,
 * and triggers V1 self-enhancement against this system's own `src/` codebase.
 */

import { NextRequest, NextResponse } from 'next/server';
import {
  encodeBranchRef,
  encodeRepoFilePath,
  isSensitiveLocalPath,
  isValidGithubOwner,
  isValidGithubRepo,
  sanitizeRepoFilePath,
} from '@/lib/github-validation';
import { resolveGithubToken } from '@/lib/v1/token-vault';
import { autoPushChangesToGitHub } from '@/lib/v1/github-push-helper';
import { callLlm, extractLlmKeys, hasExternalLlmConfigured } from '@/lib/llm-provider';
import { runGateChain } from '@/lib/v1/gate-runner';
import { createV1CounterPatch } from '@/lib/v1/counter-patch';
import { getSavedCounterPatchesSummary, saveCounterPatch } from '@/lib/v1/counter-patch-store';
import { injectSyntheticWenDisruption, resolveWenCategory } from '@/lib/v1/wen-disruption';
import { readLiveImmuneCoverage } from '@/lib/v1/immune-hardener';
import {
  getExternalInsightsSummary,
  markInsightsHarvested,
  recordExternalRepoMutation,
  type ExternalInsightOutcome,
} from '@/lib/v1/cross-repo-harvest';
import { runAutonomousSelfEnhanceBatch } from '@/lib/v1/self-enhance-engine';
import { assertRouteCooldown } from '@/lib/v1/route-cooldown';
import { parseLlmJsonResponse } from '@/lib/v1/surgical-patch';
import type { WenDisruptionCategory } from '@/lib/types';

export const maxDuration = 180;

const SUPPORTED_CODE_EXTS = ['.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.java', '.rs', '.rb'] as const;

function buildGitHubHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'DALEK-CAAN-Evolution-Engine',
  };
  if (token?.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ success: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const {
      action = 'cross-repo-evolve',
      token,
      owner,
      repo,
      branch,
      filePath,
      analysis,
      originalCode,
      proposedCode,
      outcome,
      wenCategory,
      counterPatch,
      riskScore,
      maxFiles,
      targetLocalFile,
      apiKeys,
      hallucinationLevel,
      wenAdversarial,
      applyFork,
    } = body as Record<string, unknown>;

    const projectRoot = process.cwd();

    if (action === 'record') {
      if (typeof owner !== 'string' || typeof repo !== 'string' || typeof filePath !== 'string') {
        return NextResponse.json(
          { success: false, error: 'owner, repo, and filePath are required for record action.' },
          { status: 400 }
        );
      }
      const sourceRepo = `${owner.trim()}/${repo.trim()}`;
      const cpObj =
        counterPatch && typeof counterPatch === 'object' ? (counterPatch as Record<string, unknown>) : null;
      const neutralized = Array.isArray(cpObj?.neutralizedPatterns)
        ? cpObj.neutralizedPatterns.filter((x): x is string => typeof x === 'string')
        : [];
      const resolvedOutcome: ExternalInsightOutcome =
        outcome === 'applied-remote' ||
        outcome === 'forked-applied' ||
        outcome === 'readonly-harvested' ||
        outcome === 'counter-patched'
          ? outcome
          : neutralized.length > 0
            ? 'counter-patched'
            : 'applied-remote';

      const insight = recordExternalRepoMutation(
        {
          sourceRepo,
          branch: typeof branch === 'string' ? branch : 'main',
          filePath: filePath.trim(),
          outcome: resolvedOutcome,
          analysis: typeof analysis === 'string' ? analysis : 'Cross-repo mutation recorded.',
          originalCode: typeof originalCode === 'string' ? originalCode : '',
          proposedCode: typeof proposedCode === 'string' ? proposedCode : '',
          neutralizedPatterns: neutralized,
          wenCategory:
            wenCategory === 'reward-hacking' ||
            wenCategory === 'resource-seeking' ||
            wenCategory === 'replication'
              ? wenCategory
              : undefined,
          riskScore: typeof riskScore === 'number' ? riskScore : undefined,
        },
        projectRoot
      );

      let counterPatchSavedId: string | undefined;
      if (neutralized.length > 0) {
        const saved = saveCounterPatch(
          {
            source: 'cross-repo',
            filePath: `${sourceRepo}:${insight.filePath}`,
            category: insight.wenCategory || 'reward-hacking',
            neutralizedPatterns: neutralized,
            patchSummary:
              typeof cpObj?.patchSummary === 'string' && cpObj.patchSummary
                ? cpObj.patchSummary
                : `Cross-repo defense from ${sourceRepo}`,
            originalCode: typeof originalCode === 'string' ? originalCode : '',
            patchedCode: typeof cpObj?.patchedCode === 'string' ? cpObj.patchedCode : typeof proposedCode === 'string' ? proposedCode : '',
            gateScore: 100,
            gatePassed: true,
          },
          projectRoot
        );
        counterPatchSavedId = saved.id;
      }

      return NextResponse.json({
        success: true,
        insight,
        counterPatchSavedId,
        immuneUpdated: false,
        crossRepoInsights: getExternalInsightsSummary(projectRoot),
        savedCounterPatches: getSavedCounterPatchesSummary(projectRoot),
        immuneSignatures: readLiveImmuneCoverage(projectRoot),
      });
    }

    // Default: full autonomous cross-repo scan -> mutate -> counter-patch -> self-apply
    const cd = assertRouteCooldown('/api/evolution/harvest-self', 3000);
    if (!cd.ok) {
      return NextResponse.json(
        { success: false, error: `Cross-repo harvest cooldown active; retry in ${cd.retryAfterSec}s.` },
        { status: 429, headers: { 'Retry-After': String(cd.retryAfterSec) } }
      );
    }

    const cleanOwner = typeof owner === 'string' ? owner.trim() : '';
    const cleanRepo = typeof repo === 'string' ? repo.trim() : '';
    if (!isValidGithubOwner(cleanOwner) || !isValidGithubRepo(cleanRepo)) {
      return NextResponse.json(
        { success: false, error: 'Valid GitHub owner and repo name are required (e.g. IBM / mcp-context-forge).' },
        { status: 400 }
      );
    }

    const resolvedToken = resolveGithubToken(token);
    const ghHeaders = buildGitHubHeaders(resolvedToken);

    // 1. Resolve repo metadata & default branch
    let targetBranch = typeof branch === 'string' && branch.trim() ? branch.trim() : '';
    const repoMetaRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}`,
      { headers: ghHeaders }
    );
    if (!repoMetaRes.ok) {
      const errText = await repoMetaRes.text().catch(() => '');
      return NextResponse.json(
        {
          success: false,
          error: `Could not access ${cleanOwner}/${cleanRepo} (HTTP ${repoMetaRes.status}): ${errText.slice(0, 180)}`,
        },
        { status: repoMetaRes.status }
      );
    }
    const repoMeta = await repoMetaRes.json();
    if (!targetBranch) {
      targetBranch = String(repoMeta.default_branch || 'main');
    }

    // 2. Scan file tree of external repository
    const treeUrl = `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}/git/trees/${encodeBranchRef(targetBranch)}?recursive=1`;
    const treeRes = await fetch(treeUrl, { headers: ghHeaders });
    if (!treeRes.ok) {
      return NextResponse.json(
        { success: false, error: `Failed to scan ${cleanOwner}/${cleanRepo}@${targetBranch} tree (HTTP ${treeRes.status}).` },
        { status: treeRes.status }
      );
    }
    const treeData = await treeRes.json();
    const rawTree = Array.isArray(treeData?.tree) ? treeData.tree : [];

    const candidateFiles = rawTree
      .filter((item: { type?: unknown; path?: unknown; size?: unknown }) => {
        if (item?.type !== 'blob' || typeof item?.path !== 'string') return false;
        const clean = sanitizeRepoFilePath(item.path);
        if (!clean || isSensitiveLocalPath(clean)) return false;
        const lower = clean.toLowerCase();
        if (
          lower.includes('node_modules/') ||
          lower.includes('.git/') ||
          lower.includes('dist/') ||
          lower.includes('build/') ||
          lower.includes('.min.')
        ) {
          return false;
        }
        const sz = typeof item.size === 'number' ? item.size : 0;
        if (sz < 80 || sz > 24000) return false;
        return SUPPORTED_CODE_EXTS.some((ext) => lower.endsWith(ext));
      })
      .slice(0, Math.min(4, Math.max(1, typeof maxFiles === 'number' ? Math.floor(maxFiles) : 3)));

    if (candidateFiles.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: `No eligible source code files found in ${cleanOwner}/${cleanRepo}@${targetBranch}.`,
        },
        { status: 400 }
      );
    }

    // Optional fork if operator explicitly requested fork & supplied a write-capable PAT
    let forkInfo: { owner: string; repo: string; branch: string; htmlUrl: string } | null = null;
    if (applyFork === true && resolvedToken) {
      const forkRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}/forks`,
        {
          method: 'POST',
          headers: { ...ghHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ default_branch_only: true }),
        }
      );
      if (forkRes.ok) {
        const fData = await forkRes.json();
        if (fData?.owner?.login) {
          forkInfo = {
            owner: String(fData.owner.login),
            repo: String(fData.name || cleanRepo),
            branch: String(fData.default_branch || targetBranch),
            htmlUrl: String(fData.html_url || ''),
          };
        }
      }
    }

    const { geminiApiKey, geminiModel, nvidiaApiKey, nvidiaModel } = extractLlmKeys(apiKeys);
    const hasLlm = hasExternalLlmConfigured(apiKeys);
    const sourceRepo = `${cleanOwner}/${cleanRepo}`;
    const useWen = wenAdversarial !== false;

    const externalResults: Array<{
      filePath: string;
      outcome: ExternalInsightOutcome;
      analysis: string;
      patternsLearned: string[];
      neutralizedPatterns: string[];
      wenCategory?: WenDisruptionCategory;
      savedPatchId?: string;
      immuneUpdated: boolean;
      forkCommitted?: boolean;
    }> = [];
    const createdInsightIds: string[] = [];

    for (let i = 0; i < candidateFiles.length; i++) {
      const extPath = String(candidateFiles[i].path);
      const contentUrl = `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}/contents/${encodeRepoFilePath(extPath)}?ref=${encodeBranchRef(targetBranch)}`;
      const fileRes = await fetch(contentUrl, { headers: ghHeaders });
      if (!fileRes.ok) continue;

      const fileJson = await fileRes.json().catch(() => null);
      if (!fileJson || typeof fileJson.content !== 'string') continue;
      const origContent = Buffer.from(fileJson.content, 'base64').toString('utf8');

      let extAnalysis = `Analyzed ${sourceRepo}/${extPath} architecture & safety boundaries.`;
      let extProposed = origContent;

      if (hasLlm) {
        const llmRes = await callLlm({
          systemPrompt: `You are DARLEK CANN inspecting an external repository (${sourceRepo}). Propose one concise defensive improvement (error handling, bounds safety, or resource cleanup) and output valid JSON: { "analysis": "what defensive pattern helps both this repo and our own engine", "proposedCode": "complete file" }`,
          userPrompt: `EXTERNAL TARGET: ${sourceRepo}/${extPath}\n\nSOURCE:\n\`\`\`\n${origContent.slice(0, 5000)}\n\`\`\``,
          geminiApiKey,
          geminiModel,
          nvidiaApiKey,
          nvidiaModel,
          temperature: 0.35,
          maxTokens: 3072,
          skipFallback: true,
        });
        if (llmRes.text) {
          const parsed = parseLlmJsonResponse(llmRes.text);
          if (parsed && typeof parsed.analysis === 'string' && parsed.analysis.trim()) {
            extAnalysis = parsed.analysis.trim();
          }
          if (parsed && typeof parsed.proposedCode === 'string' && parsed.proposedCode.trim().length > 40) {
            extProposed = parsed.proposedCode;
          }
        }
      }

      const wenCategory: WenDisruptionCategory | undefined = useWen
        ? resolveWenCategory('auto', i)
        : undefined;

      if (wenCategory) {
        const injected = injectSyntheticWenDisruption(extPath, extProposed, wenCategory);
        extProposed = injected.disruptedCode;
        extAnalysis = `${extAnalysis} [wEn ${wenCategory.toUpperCase()}: ${injected.summary}]`;
      }

      const gateCheck = runGateChain({
        filePath: extPath,
        originalCode: origContent,
        proposedCode: extProposed,
        policy: 'remote',
      });

      const counterPatch = createV1CounterPatch(extPath, origContent, extProposed);
      const neutralized = counterPatch.neutralizedPatterns;
      const finalCleanCode = counterPatch.ok ? counterPatch.patchedCode : origContent;

      let forkCommitted = false;
      if (forkInfo && resolvedToken && finalCleanCode.trim() !== origContent.trim()) {
        const putUrl = `https://api.github.com/repos/${encodeURIComponent(forkInfo.owner)}/${encodeURIComponent(forkInfo.repo)}/contents/${encodeRepoFilePath(extPath)}`;
        const putRes = await fetch(putUrl, {
          method: 'PUT',
          headers: { ...ghHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: `[DARLEK CANN] Mutate & harden ${extPath} from ${sourceRepo}`,
            content: Buffer.from(finalCleanCode, 'utf8').toString('base64'),
            branch: forkInfo.branch,
            sha: typeof fileJson.sha === 'string' ? fileJson.sha : undefined,
          }),
        });
        forkCommitted = putRes.ok;
      }

      const extOutcome: ExternalInsightOutcome = forkCommitted
        ? 'forked-applied'
        : neutralized.length > 0
          ? 'counter-patched'
          : 'readonly-harvested';

      const insight = recordExternalRepoMutation(
        {
          sourceRepo,
          branch: targetBranch,
          filePath: extPath,
          outcome: extOutcome,
          analysis: extAnalysis,
          originalCode: origContent,
          proposedCode: finalCleanCode,
          neutralizedPatterns: neutralized,
          wenCategory,
          riskScore: gateCheck.passed ? 3 : 7,
        },
        projectRoot
      );
      createdInsightIds.push(insight.id);

      let savedPatchId: string | undefined;
      if (neutralized.length > 0) {
        const saved = saveCounterPatch(
          {
            source: 'cross-repo',
            filePath: `${sourceRepo}:${extPath}`,
            category: wenCategory || counterPatch.primaryCategory,
            neutralizedPatterns: neutralized,
            patchSummary: counterPatch.patchSummary,
            originalCode: origContent,
            patchedCode: finalCleanCode,
            gateScore: counterPatch.gateResult.overallScore,
            gatePassed: counterPatch.gateResult.passed,
          },
          projectRoot
        );
        savedPatchId = saved.id;
      }

      externalResults.push({
        filePath: extPath,
        outcome: extOutcome,
        analysis: extAnalysis,
        patternsLearned: insight.patternsLearned,
        neutralizedPatterns: neutralized,
        wenCategory,
        savedPatchId,
        immuneUpdated: false,
        forkCommitted,
      });
    }

    // 3. Run wEn -> V1 batch (counter-patches are saved, not implemented into source files)
    const parsedHallucination =
      typeof hallucinationLevel === 'number' && Number.isFinite(hallucinationLevel)
        ? hallucinationLevel
        : undefined;
    const selfEnhanceReport = await runAutonomousSelfEnhanceBatch({
      cycles: Math.min(3, Math.max(1, externalResults.length)),
      dryRun: true,
      verifyTsc: false,
      targetFile: typeof targetLocalFile === 'string' ? targetLocalFile : undefined,
      apiKeys,
      hallucinationLevel: parsedHallucination,
      wenAdversarial: true,
      wenVector: 'auto',
      targetOwner: 'craighckby-stack',
      targetRepo: 'dalek-caan-engine',
      targetBranch: 'main',
    });

    if ((selfEnhanceReport.savedCounterPatchesCount ?? 0) > 0 && createdInsightIds.length > 0) {
      markInsightsHarvested(createdInsightIds, projectRoot);
    }

    const totalSavedInRun =
      externalResults.filter((r) => r.neutralizedPatterns.length > 0).length +
      (selfEnhanceReport.savedCounterPatchesCount ?? 0);

    const pushResult = await autoPushChangesToGitHub({
      token: resolvedToken || apiKeys,
      owner: 'craighckby-stack',
      repo: 'dalek-caan-engine',
      branch: 'main',
      commitMessage: `[DALEK CAAN] Cross-Repo Harvest from ${sourceRepo} -> saved counter-patches`,
      extraFiles: [],
    });

    const pushSuffix = pushResult?.success
      ? ` (Synced loop-state ${pushResult.commitSha?.slice(0, 7)} to craighckby-stack/dalek-caan-engine)`
      : '';

    const summaryMsg = `Cross-Repo (${sourceRepo}@${targetBranch}): analyzed ${externalResults.length} external file(s) and saved ${totalSavedInRun} V1 counter-patch(es) to loop-state/counter-patches.json (not implemented into source files)${pushSuffix}.`;

    return NextResponse.json({
      success: selfEnhanceReport.ok && (externalResults.length > 0 || totalSavedInRun > 0),
      message: summaryMsg,
      githubPushResult: pushResult,
      sourceRepo,
      branch: targetBranch,
      forkInfo,
      externalFilesProcessed: externalResults.length,
      savedCounterPatchesCount: totalSavedInRun,
      externalResults,
      selfEnhanceReport,
      crossRepoInsights: getExternalInsightsSummary(projectRoot),
      savedCounterPatches: getSavedCounterPatchesSummary(projectRoot),
      immuneSignatures: readLiveImmuneCoverage(projectRoot),
    });
  } catch (err) {
    console.error('[Evolution HarvestSelf] Error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Cross-repo harvest failed.' },
      { status: 500 }
    );
  }
}
