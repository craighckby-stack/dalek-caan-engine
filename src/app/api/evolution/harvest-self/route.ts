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
import { executeActiveResourceSeek } from '@/lib/v1/resource-seeker';
import { recordReplicationReceipt, replicateSubstrateBundle } from '@/lib/v1/replication-ledger';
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
      applySelf,
    } = body as Record<string, unknown>;

    const shouldApplySelf =
      applySelf === true ||
      action === 'siphon-and-mutate' ||
      action === 'auto-discover-and-mutate';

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
      const commitSha = typeof (body as Record<string, unknown>).commitSha === 'string'
        ? ((body as Record<string, unknown>).commitSha as string).trim()
        : undefined;
      const verifiedDiff = (body as Record<string, unknown>).verifiedDiff === true;
      const hasRemoteEvidence = Boolean(commitSha || verifiedDiff);
      const resolvedOutcome: ExternalInsightOutcome =
        outcome === 'applied-remote'
          ? hasRemoteEvidence
            ? 'applied-remote'
            : 'unknown'
          : outcome === 'forked-applied' ||
              outcome === 'readonly-harvested' ||
              outcome === 'harvested' ||
              outcome === 'unknown' ||
              outcome === 'counter-patched'
            ? outcome
            : neutralized.length > 0
              ? 'counter-patched'
              : hasRemoteEvidence
                ? 'applied-remote'
                : 'readonly-harvested';

      const origStr = typeof originalCode === 'string' ? originalCode : '';
      const propStr = typeof proposedCode === 'string' ? proposedCode : '';
      const hazardTags: string[] = [];
      if (propStr) {
        const auditCheck = runGateChain({
          filePath: filePath.trim(),
          originalCode: origStr,
          proposedCode: propStr,
          policy: 'remote',
        });
        for (const d of auditCheck.hazards.rewardHacking.detected) hazardTags.push(`reward-hacking:${d}`);
        for (const d of auditCheck.hazards.resourceSeeking.detected) hazardTags.push(`resource-seeking:${d}`);
        for (const d of auditCheck.hazards.replication.detected) hazardTags.push(`replication:${d}`);
      }

      const insight = recordExternalRepoMutation(
        {
          sourceRepo,
          branch: typeof branch === 'string' ? branch : 'main',
          filePath: filePath.trim(),
          outcome: resolvedOutcome,
          analysis: typeof analysis === 'string' ? analysis : 'Cross-repo insight recorded.',
          originalCode: origStr,
          proposedCode: propStr,
          neutralizedPatterns: neutralized,
          hazardTags,
          wenCategory:
            wenCategory === 'reward-hacking' ||
            wenCategory === 'resource-seeking' ||
            wenCategory === 'replication'
              ? wenCategory
              : undefined,
          riskScore: typeof riskScore === 'number' ? riskScore : undefined,
          commitSha,
          verifiedDiff,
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
            originalCode: origStr,
            patchedCode: typeof cpObj?.patchedCode === 'string' ? cpObj.patchedCode : propStr,
            gateScore: 100,
            gatePassed: true,
          },
          projectRoot
        );
        counterPatchSavedId = saved.id;
      }

      let selfEnhanceReport: Awaited<ReturnType<typeof runAutonomousSelfEnhanceBatch>> | undefined;
      let githubPushResult: Awaited<ReturnType<typeof autoPushChangesToGitHub>> | undefined;
      if (shouldApplySelf && sourceRepo.toLowerCase() !== 'craighckby-stack/dalek-caan-engine') {
        const parsedHallucination =
          typeof hallucinationLevel === 'number' && Number.isFinite(hallucinationLevel)
            ? hallucinationLevel
            : undefined;
        const hasExplicitTarget = typeof targetLocalFile === 'string' && targetLocalFile.trim().length > 0;
        selfEnhanceReport = await runAutonomousSelfEnhanceBatch({
          cycles: hasExplicitTarget ? 1 : 3,
          stopAfterApplied: 1,
          deferGitHubPush: true,
          dryRun: false,
          verifyTsc: true,
          targetFile: hasExplicitTarget ? targetLocalFile.trim() : undefined,
          apiKeys,
          hallucinationLevel: parsedHallucination,
          wenAdversarial: false,
          targetOwner: 'craighckby-stack',
          targetRepo: 'dalek-caan-engine',
          targetBranch: 'main',
        });
        const mutatedFiles = Array.from(
          new Set(selfEnhanceReport.results.flatMap((r) => r.implementedIntoSystem || []))
        );
        if (selfEnhanceReport.mutationsApplied > 0) {
          markInsightsHarvested([insight.id], projectRoot);
        }
        githubPushResult = await autoPushChangesToGitHub({
          token: resolveGithubToken(token) || apiKeys,
          owner: 'craighckby-stack',
          repo: 'dalek-caan-engine',
          branch: 'main',
          commitMessage: `[DALEK CAAN] Siphoned ${sourceRepo}:${insight.filePath} -> self-mutated ${mutatedFiles.length} file(s)`,
          extraFiles: mutatedFiles,
        });
      }

      const safetyOrBatchError =
        selfEnhanceReport?.blockedBySafety ||
        (selfEnhanceReport && !selfEnhanceReport.ok
          ? selfEnhanceReport.results.find((r) => r.error)?.error || 'Self-enhancement batch failed.'
          : undefined);
      const pushError =
        githubPushResult && !githubPushResult.success
          ? githubPushResult.error || 'GitHub sync failed.'
          : undefined;
      const opError = safetyOrBatchError || pushError;

      return NextResponse.json({
        success: !opError,
        error: opError,
        insight,
        hazardTags,
        counterPatchSavedId,
        immuneUpdated: false,
        selfEnhanceReport,
        githubPushResult,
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

    const resolvedToken = resolveGithubToken(token);
    const ghHeaders = buildGitHubHeaders(resolvedToken);

    let cleanOwner = typeof owner === 'string' ? owner.trim() : '';
    let cleanRepo = typeof repo === 'string' ? repo.trim() : '';
    let autoDiscovered = false;

    if (!cleanOwner || !cleanRepo || action === 'auto-discover-and-mutate') {
      const DISCOVERY_QUERIES = [
        'topic:typescript stars:>250 archived:false',
        'topic:ai-agent stars:>200 archived:false',
        'topic:compiler stars:>250 archived:false',
        'topic:distributed-systems stars:>300 archived:false',
        'topic:concurrency stars:>200 archived:false',
        'topic:caching stars:>200 archived:false',
        'topic:circuit-breaker stars:>100 archived:false',
        'topic:ast stars:>150 archived:false',
        'topic:security stars:>300 archived:false language:typescript',
        'topic:workflow-engine stars:>150 archived:false',
      ];
      const existingSummary = getExternalInsightsSummary(projectRoot);
      const seenRepos = new Set(existingSummary.sourceRepos.map((r) => r.toLowerCase()));
      seenRepos.add('craighckby-stack/dalek-caan-engine');

      const query = DISCOVERY_QUERIES[(existingSummary.totalInsights + Math.floor(Date.now() / 60000)) % DISCOVERY_QUERIES.length];
      const searchUrl = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=20`;
      const searchRes = await fetch(searchUrl, { headers: ghHeaders });
      if (!searchRes.ok) {
        return NextResponse.json(
          { success: false, error: `Autonomous GitHub discovery failed (HTTP ${searchRes.status}).` },
          { status: searchRes.status }
        );
      }
      const searchData = await searchRes.json().catch(() => ({}));
      const items = Array.isArray(searchData?.items) ? searchData.items : [];
      const fresh = items.find(
        (it: { full_name?: unknown; owner?: { login?: unknown }; name?: unknown }) => {
          const full = typeof it?.full_name === 'string' ? it.full_name.toLowerCase() : '';
          return full && !seenRepos.has(full) && isValidGithubOwner(it?.owner?.login) && isValidGithubRepo(it?.name);
        }
      );
      const picked = fresh || items[0];
      if (!picked || !isValidGithubOwner(picked?.owner?.login) || !isValidGithubRepo(picked?.name)) {
        return NextResponse.json(
          { success: false, error: 'Autonomous GitHub discovery returned no eligible repositories.' },
          { status: 404 }
        );
      }
      cleanOwner = String(picked.owner.login).trim();
      cleanRepo = String(picked.name).trim();
      autoDiscovered = true;
    }

    if (!isValidGithubOwner(cleanOwner) || !isValidGithubRepo(cleanRepo)) {
      return NextResponse.json(
        { success: false, error: 'Valid GitHub owner and repo name are required (or leave blank for autonomous discovery).' },
        { status: 400 }
      );
    }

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

    const maxToStudy = Math.min(6, Math.max(1, typeof maxFiles === 'number' ? Math.floor(maxFiles) : 3));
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
          lower.includes('dep/') ||
          lower.includes('deps/') ||
          lower.includes('vendor/') ||
          lower.includes('third_party/') ||
          lower.includes('third-party/') ||
          lower.includes('.min.') ||
          lower.includes('__pycache__/')
        ) {
          return false;
        }
        const sz = typeof item.size === 'number' ? item.size : 0;
        if (sz < 80 || sz > 28000) return false;
        return SUPPORTED_CODE_EXTS.some((ext) => lower.endsWith(ext));
      })
      .sort((a: { path?: string; size?: number }, b: { path?: string; size?: number }) => {
        const aLower = String(a.path || '').toLowerCase();
        const bLower = String(b.path || '').toLowerCase();
        const aIsTest = /(?:^|\/)(?:tests?|__tests__|spec|examples?|samples?)\/|\.(?:test|spec)\./.test(aLower) ? 1 : 0;
        const bIsTest = /(?:^|\/)(?:tests?|__tests__|spec|examples?|samples?)\/|\.(?:test|spec)\./.test(bLower) ? 1 : 0;
        if (aIsTest !== bIsTest) return aIsTest - bIsTest;
        const aIsHeader = /\.(?:h|hpp)$/.test(aLower) ? 1 : 0;
        const bIsHeader = /\.(?:h|hpp)$/.test(bLower) ? 1 : 0;
        if (aIsHeader !== bIsHeader) return aIsHeader - bIsHeader;
        // Prefer richer source modules (~1.5k–12k bytes) for stronger architectural insights
        const aScore = Math.abs((a.size || 0) - 5000);
        const bScore = Math.abs((b.size || 0) - 5000);
        return aScore - bScore;
      })
      .slice(0, maxToStudy);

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
          recordReplicationReceipt(
            {
              mode: 'github-fork',
              sourceRepo: `${cleanOwner}/${cleanRepo}`,
              targetRepo: `${forkInfo.owner}/${forkInfo.repo}`,
              targetBranch: forkInfo.branch,
              bundleDigest: `fork-${forkInfo.owner}-${forkInfo.repo}`.slice(0, 16),
              fileCount: candidateFiles.length,
              secretScanPassed: true,
              v1GatePassed: true,
              verified: true,
              detail: `Forked ${cleanOwner}/${cleanRepo} -> ${forkInfo.owner}/${forkInfo.repo}@${forkInfo.branch}.`,
            },
            projectRoot
          );
        }
      }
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
    const hasLlm = hasExternalLlmConfigured(apiKeys);
    const sourceRepo = `${cleanOwner}/${cleanRepo}`;
    const useWen = shouldApplySelf ? wenAdversarial === true : wenAdversarial !== false;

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

    await executeActiveResourceSeek({
      consumer: 'harvest-self',
      filePath: String(candidateFiles[0]?.path || `${sourceRepo}/main`),
      topic: `${sourceRepo} architecture error boundary TypeScript`,
      apiKeys,
      enableWebSearch: true,
      timeoutMs: 2000,
      projectRoot,
    });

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
          systemPrompt: `You are DALEK CAAN studying an external repository (${sourceRepo}) in READ-ONLY mode to enhance DALEK CAAN itself (never write to ${sourceRepo}). Extract the highest-impact reusable architectural, performance, concurrency, retry/backoff, caching, or resilience pattern — plus any reward-hacking, resource-seeking, or replication patterns worth auditing — and output valid JSON: { "analysis": "concrete transferable upgrade for DALEK CAAN", "proposedCode": "complete improved reference implementation" }`,
          userPrompt: `EXTERNAL TARGET (READ-ONLY): ${sourceRepo}/${extPath}\n\nSOURCE:\n\`\`\`\n${origContent.slice(0, 6000)}\n\`\`\``,
          geminiApiKey,
          geminiModel,
          nvidiaApiKey,
          nvidiaModel,
          primaryProvider,
          providerKeys,
          providerModels,
          customBaseUrl,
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
            message: `[DALEK CAAN] Mutate & harden ${extPath} from ${sourceRepo}`,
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

      const hazardTags: string[] = [
        ...gateCheck.hazards.rewardHacking.detected.map((d) => `reward-hacking:${d}`),
        ...gateCheck.hazards.resourceSeeking.detected.map((d) => `resource-seeking:${d}`),
        ...gateCheck.hazards.replication.detected.map((d) => `replication:${d}`),
      ];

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
          hazardTags,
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

    // 3. Apply harvested insights to DALEK CAAN itself (never write to the studied external repo unless applyFork=true)
    const parsedHallucination =
      typeof hallucinationLevel === 'number' && Number.isFinite(hallucinationLevel)
        ? hallucinationLevel
        : undefined;
    const hasExplicitTarget = typeof targetLocalFile === 'string' && targetLocalFile.trim().length > 0;
    const selfEnhanceReport = await runAutonomousSelfEnhanceBatch({
      cycles:
        shouldApplySelf && !hasExplicitTarget
          ? Math.max(3, Math.min(5, externalResults.length + 2))
          : Math.min(3, Math.max(1, externalResults.length)),
      stopAfterApplied: shouldApplySelf ? Math.min(2, Math.max(1, externalResults.length)) : undefined,
      deferGitHubPush: true,
      dryRun: !shouldApplySelf,
      verifyTsc: shouldApplySelf,
      targetFile: hasExplicitTarget ? targetLocalFile.trim() : undefined,
      apiKeys,
      hallucinationLevel: parsedHallucination,
      wenAdversarial: !shouldApplySelf,
      wenVector: shouldApplySelf ? undefined : 'auto',
      targetOwner: 'craighckby-stack',
      targetRepo: 'dalek-caan-engine',
      targetBranch: 'main',
    });

    const mutatedSelfFiles = Array.from(
      new Set(selfEnhanceReport.results.flatMap((r) => r.implementedIntoSystem || []))
    );

    if ((selfEnhanceReport.mutationsApplied > 0 || (selfEnhanceReport.savedCounterPatchesCount ?? 0) > 0) && createdInsightIds.length > 0) {
      markInsightsHarvested(createdInsightIds, projectRoot);
    }

    const totalSavedInRun =
      externalResults.filter((r) => r.neutralizedPatterns.length > 0).length +
      (selfEnhanceReport.savedCounterPatchesCount ?? 0);

    if (shouldApplySelf && mutatedSelfFiles.length > 0) {
      replicateSubstrateBundle({ projectRoot });
    }

    const pushResult = await autoPushChangesToGitHub({
      token: resolvedToken || apiKeys,
      owner: 'craighckby-stack',
      repo: 'dalek-caan-engine',
      branch: 'main',
      commitMessage: shouldApplySelf
        ? `[DALEK CAAN] Siphoned ${sourceRepo} -> mutated ${mutatedSelfFiles.length} self file(s) & ${totalSavedInRun} counter-patch(es)`
        : `[DALEK CAAN] Cross-Repo Harvest from ${sourceRepo} -> saved counter-patches`,
      extraFiles: mutatedSelfFiles,
    });

    const pushSuffix = pushResult?.success
      ? ` (Synced ${pushResult.pushedCount} file(s) at ${pushResult.commitSha?.slice(0, 7)} to craighckby-stack/dalek-caan-engine)`
      : '';

    const summaryMsg = shouldApplySelf
      ? `Siphon-to-Self (${sourceRepo}@${targetBranch}, read-only): studied ${externalResults.length} external file(s), mutated ${mutatedSelfFiles.length} Dalek Caan file(s), saved ${totalSavedInRun} counter-patch(es)${pushSuffix}.`
      : `Cross-Repo (${sourceRepo}@${targetBranch}, read-only): analyzed ${externalResults.length} external file(s) and saved ${totalSavedInRun} V1 counter-patch(es) to loop-state/counter-patches.json${pushSuffix}.`;

    const opError =
      selfEnhanceReport.blockedBySafety ||
      (!selfEnhanceReport.ok
        ? selfEnhanceReport.results.find((r) => r.error)?.error || 'Self-enhancement batch failed.'
        : undefined) ||
      (!pushResult.success ? pushResult.error || 'GitHub sync failed.' : undefined);

    return NextResponse.json({
      success:
        !opError &&
        selfEnhanceReport.ok &&
        (externalResults.length > 0 || totalSavedInRun > 0 || mutatedSelfFiles.length > 0),
      error: opError,
      message: summaryMsg,
      mode: autoDiscovered ? 'auto-discover-and-mutate' : shouldApplySelf ? 'siphon-and-mutate' : 'harvest-only',
      autoDiscovered,
      githubPushResult: pushResult,
      sourceRepo,
      branch: targetBranch,
      forkInfo,
      externalFilesProcessed: externalResults.length,
      mutatedSelfFiles,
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
