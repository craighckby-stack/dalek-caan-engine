/**
 * route.ts — TypeScript module (341 lines, complexity 4/10)
 * Key units: POST
 */
import { NextRequest, NextResponse } from 'next/server';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import crypto from 'crypto';
import {
  describeGithubValidationIssues,
  encodeBranchRef,
} from '@/lib/github-validation';
import { scanCodeForSecrets, scanCommitMessage } from '@/lib/v1/secret-scan';
import { resolveGithubToken } from '@/lib/v1/token-vault';
import { recordReplicationReceipt } from '@/lib/v1/replication-ledger';

export const maxDuration = 300;

const ENHANCEMENT_FILES = [
  'src/app/api/route.ts',
  'src/app/api/chat/route.ts',
  'src/app/api/evolution/propose/route.ts',
  'src/app/api/evolution/coherence-gate/route.ts',
  'src/app/api/evolution/health/route.ts',
  'src/app/api/evolution/debate/route.ts',
  'src/app/api/evolution/analyze-impact/route.ts',
  'src/app/api/evolution/auto-test/route.ts',
  'src/app/api/evolution/orchestra/route.ts',
  'src/app/api/evolution/harvest-self/route.ts',
  'src/app/api/self-enhance/status/route.ts',
  'src/app/api/v1/remediate/route.ts',
  'src/app/api/search/web/route.ts',
  'src/app/api/vault/route.ts',
  'src/app/api/brain/route.ts',
  'src/app/api/github/write-file/route.ts',
  'src/app/api/github/read-file/route.ts',
  'src/app/api/github/scan/route.ts',
  'src/app/api/github/fork/route.ts',
  'src/app/api/github/push-enhancements/route.ts',
  'src/app/api/github/create-repo/route.ts',
  'src/app/api/github/create-system-repo/route.ts',
  'src/app/api/github/create-branch/route.ts',
  'src/app/api/github/bulk-commit/route.ts',
  'src/app/api/github/branches/route.ts',
  'src/app/api/github/user-repos/route.ts',
  'src/app/api/setup/test-connection/route.ts',
  'src/app/api/system/reboot/route.ts',
  'src/hooks/use-toast.ts',
  'src/hooks/useChatCommands.ts',
  'src/hooks/useMutationFlow.ts',
  'src/hooks/useQuickActions.ts',
  'src/hooks/useSetupHandlers.ts',
  'src/types/brain-runtime.d.ts',
  'src/lib/brain.ts',
  'src/lib/constants.ts',
  'src/lib/dalek-brain.ts',
  'src/lib/db.ts',
  'src/lib/debate-helpers.ts',
  'src/lib/default-prompts.ts',
  'src/lib/gemini.ts',
  'src/lib/github-validation.ts',
  'src/lib/llm-provider.ts',
  'src/lib/llm-providers-registry.ts',
  'src/lib/llm-compat-client.ts',
  'src/lib/neural_codec.ts',
  'src/lib/nvidia.ts',
  'src/lib/page-utils.ts',
  'src/lib/types.ts',
  'src/lib/utils.ts',
  'src/lib/v1-immune-signatures.ts',
  'src/lib/v1/protected-files.ts',
  'src/lib/v1/prompt-scrub.ts',
  'src/lib/v1/secret-scan.ts',
  'src/lib/v1/structural-validator.ts',
  'src/lib/v1/ast-diff-gate.ts',
  'src/lib/v1/mutation-guard.ts',
  'src/lib/v1/safety-state.ts',
  'src/lib/v1/gate-runner.ts',
  'src/lib/v1/self-enhance-engine.ts',
  'src/lib/v1/surgical-patch.ts',
  'src/lib/v1/token-vault.ts',
  'src/lib/v1/tsc-runner.ts',
  'src/lib/v1/net-status.ts',
  'src/lib/v1/temperature.ts',
  'src/lib/v1/gate-integrity-probe.ts',
  'src/lib/v1/mutation-history.ts',
  'src/lib/v1/route-cooldown.ts',
  'src/lib/v1/proposal-modes.ts',
  'src/lib/v1/hazard-ledger.ts',
  'src/lib/v1/counter-patch.ts',
  'src/lib/v1/counter-patch-store.ts',
  'src/lib/v1/wen-disruption.ts',
  'src/lib/v1/immune-hardener.ts',
  'src/lib/v1/cross-repo-harvest.ts',
  'src/lib/v1/scan-filter.ts',
  'src/lib/v1/evaluation-report.ts',
  'src/lib/v1/commit-guard.ts',
  'src/lib/v1/self-improve-proof.ts',
  'src/lib/v1/behavioural-evaluator.ts',
  'src/lib/v1/web-search.ts',
  'src/lib/v1/intelligence-store.ts',
  'src/lib/v1/cognitive-evaluator.ts',
  'src/lib/v1/resource-seeker.ts',
  'src/lib/v1/replication-ledger.ts',
  'src/lib/v1/__tests__/v1-core.test.ts',
  'vitest.config.ts',
  'package.json',
  'README.md',
  'src/components/AgentOrchestra.tsx',
  'src/components/LlmManufacturersSection.tsx',
  'src/components/orchestra/AgentConfigModal.tsx',
  'src/components/orchestra/DiagnosticConsole.tsx',
  'src/components/HeaderBar.tsx',
  'src/components/SetupPortal.tsx',
  'src/components/StatusBar.tsx',
  'src/components/SystemModals.tsx',
  'src/components/TargetFeedPanel.tsx',
  'src/components/V1SafetyPanel.tsx',
  'src/components/ChatPanel.tsx',
  'src/components/chat/ChatSetupSteps.tsx',
  'src/components/ChatMessage.tsx',
  'src/components/QuickActions.tsx',
  'src/components/DashboardPanel.tsx',
  'src/components/DebateChamber.tsx',
  'src/components/EvolutionLog.tsx',
  'src/components/SaturationMetrics.tsx',
  'src/components/MutationDiffView.tsx',
  'src/components/MutationHistoryPanel.tsx',
  'src/app/page.tsx',
  'src/app/layout.tsx',
  'src/app/globals.css',
  'prisma/schema.prisma',
  'scripts/run-autonomous-batch.ts',
  'scripts/verify-v1-audit.ts',
  'src/components/ui/toast.tsx',
  'src/components/ui/toaster.tsx',
  'src/context/GlobalProviders.tsx',
  'src/core/types.ts',
  'src/data/brain-dna/index.ts',
  'src/hooks/useSystemBootstrap.ts',
  'src/lib/LifecycleManager.ts',
  'src/lib/persistence/hazard-ledger.ts',
  'src/lib/telemetry.ts',
  'src/lib/v1/github-push-helper.ts',
  'src/lib/v1/types.ts',
  'src/middleware/SecurityMiddleware.ts',
  'src/state/brain-runtime.ts',
];

/** Evaluates POST cleanly within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    type GithubPushEnhancementBody = {
      token: string;
      owner: string;
      repo: string;
      branch: string;
    };
    const bodyData = body as Partial<GithubPushEnhancementBody>;
    const { owner, repo, branch } = bodyData;

    const resolvedToken = resolveGithubToken(bodyData.token);
    if (!resolvedToken) {
      return NextResponse.json({ error: 'Token resolution failed or invalid' }, { status: 401 });
    }

    if (
      typeof owner !== 'string' || !owner.trim() ||
      typeof repo !== 'string' || !repo.trim() ||
      typeof branch !== 'string' || !branch.trim()
    ) {
      return NextResponse.json(
        { error: 'Invalid or missing parameter(s): owner, repo, and branch are required non-empty strings.' },
        { status: 400 }
      );
    }

    const issues = describeGithubValidationIssues({
      token: resolvedToken,
      owner,
      repo,
      branch,
    });

    const cleanToken = resolvedToken.trim();
    const rawOwner = owner.trim();
    const rawRepo = repo.trim();
    const rawBranch = branch.trim();
    const cleanOwner = encodeURIComponent(rawOwner);
    const cleanRepo = encodeURIComponent(rawRepo);
    const encodedBranch = encodeBranchRef(rawBranch);

    if (issues.length > 0) {
      return NextResponse.json(
        { error: `Invalid or missing parameter(s): ${issues.join('; ')}.` },
        { status: 400 }
      );
    }

    const headers = {
      Authorization: `Bearer ${cleanToken}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'User-Agent': 'DALEK-CAAN-Evolution-Engine',
    };

    const verifyRepoRes = await fetch(`https://api.github.com/repos/${cleanOwner}/${cleanRepo}`, { headers });

    if (!verifyRepoRes.ok && verifyRepoRes.status !== 404) {
      const verifyErr = await verifyRepoRes.text().catch(() => verifyRepoRes.statusText);
      return NextResponse.json(
        { error: `GitHub API error verifying repository ${rawOwner}/${rawRepo}: ${verifyErr}` },
        { status: verifyRepoRes.status }
      );
    }

    if (verifyRepoRes.status === 404) {
      const createRes = await fetch('https://api.github.com/user/repos', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: rawRepo,
          private: false,
          auto_init: true,
        }),
      });
      if (!createRes.ok) {
        const createErr = await createRes.text();
        return NextResponse.json(
          { error: `Failed to auto-create missing repository ${rawRepo}: ${createErr}` },
          { status: 400 }
        );
      }
      // Poll for repo readiness with exponential backoff
      let retryDelay = 2000;
      let attempts = 0;
      const maxAttempts = 5;
      while (attempts < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
        const pollRes = await fetch(`https://api.github.com/repos/${cleanOwner}/${cleanRepo}`, { headers });
        if (pollRes.ok) break;
        retryDelay = Math.min(retryDelay * 2, 10000);
        attempts++;
      }
    }

    let refSha: string | null = null;
    const refUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/ref/heads/${encodedBranch}`;
    const refRes = await fetch(refUrl, { headers });

if (refRes.ok) {
  try { const refData = await refRes.json(); refSha = refData.object?.sha || null; } catch (e) { console.error('Failed to parse ref data:', e); refSha = null; }
} else if (refRes.status === 404) {
  const mainRefUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/ref/heads/main`;
      const mainRefRes = await fetch(mainRefUrl, { headers });

      if (mainRefRes.ok) {
        const mainRefData = await mainRefRes.json();
        const mainSha = mainRefData.object?.sha;

        if (mainSha) {
          const createRefRes = await fetch(
            `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/refs`,
            {
              method: 'POST',
              headers,
              body: JSON.stringify({
                ref: `refs/heads/${rawBranch}`,
                sha: mainSha,
              }),
            }
          );
          if (createRefRes.ok) {
            refSha = mainSha;
          }
        }
      }
    }

    let baseTreeSha: string | null = null;
    if (refSha) {
      const commitUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/commits/${encodeURIComponent(refSha)}`;
      const commitRes = await fetch(commitUrl, { headers });
      if (commitRes.ok) {
        const commitData = await commitRes.json();
        baseTreeSha = commitData.tree?.sha || null;
      }
    }

    const projectRoot = join(process.cwd());
    const treeItems: Array<{ path: string; mode: string; type: string; content: string }> = [];
    const pushDetails: Array<{ file: string; success: boolean; error?: string }> = [];

    for (const filePath of ENHANCEMENT_FILES) {
      const localPath = join(/*turbopackIgnore: true*/ projectRoot, filePath);
      if (!existsSync(/*turbopackIgnore: true*/ localPath)) {
        pushDetails.push({ file: filePath, success: false, error: 'File not found locally' });
        continue;
      }

      try {
        const content = readFileSync(localPath, 'utf-8');
        const secretCheck = scanCodeForSecrets(content, filePath);
        if (!secretCheck.passed) {
          pushDetails.push({
            file: filePath,
            success: false,
            error: `V1 Secret Scan blocked: ${secretCheck.summary}`,
          });
          continue;
        }
        treeItems.push({
          path: filePath,
          mode: '100644',
          type: 'blob',
          content,
        });
        pushDetails.push({ file: filePath, success: true });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Read failure';
        pushDetails.push({ file: filePath, success: false, error: msg });
      }
    }

    if (treeItems.length === 0) {
      return NextResponse.json({ error: 'No files valid for push' }, { status: 400 });
    }

    const treeBody: Record<string, unknown> = { tree: treeItems };
    if (baseTreeSha) {
      treeBody.base_tree = baseTreeSha;
    }

    const treeRes = await fetch(`https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/trees`, {
      method: 'POST',
      headers,
      body: JSON.stringify(treeBody),
    });

    if (!treeRes.ok) {
      const errMsg = await treeRes.text();
      return NextResponse.json(
        { error: `Failed to create active git tree: ${errMsg}` },
        { status: treeRes.status }
      );
    }

    const treeData = await treeRes.json();
    const newTreeSha = treeData.sha;

    const timestamp = new Date().toISOString();
    const commitMsg = `[DALEK-CAAN][${timestamp}] Deploy State Backup: ${treeItems.length} core files | ${rawOwner}/${rawRepo}@${rawBranch}`;
    const msgCheck = scanCommitMessage(commitMsg);
    if (!msgCheck.passed) {
      return NextResponse.json(
        { error: `V1 Secret Scan blocked commit message: ${msgCheck.summary}` },
        { status: 400 }
      );
    }
    const commitBody: Record<string, unknown> = {
      message: commitMsg,
      tree: newTreeSha,
      parents: refSha ? [refSha] : [],
    };

    const createCommitRes = await fetch(
      `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/commits`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(commitBody),
      }
    );

    if (!createCommitRes.ok) {
      const errMsg = await createCommitRes.text();
      return NextResponse.json(
        { error: `Failed to synthesize git commit: ${errMsg}` },
        { status: createCommitRes.status }
      );
    }

    const createdCommitData = await createCommitRes.json();
    const newCommitSha = createdCommitData.sha;

    const updateRefRes = refSha
      ? await fetch(
          `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/refs/heads/${encodedBranch}`,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ sha: newCommitSha, force: false }),
          }
        )
      : await fetch(
          `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/refs`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ ref: `refs/heads/${rawBranch}`, sha: newCommitSha }),
          }
        );

    if (!updateRefRes.ok) {
      const errMsg = await updateRefRes.text();
      return NextResponse.json(
        { error: `Failed to update head reference of branch ${rawBranch}: ${errMsg}` },
        { status: updateRefRes.status }
      );
    }

    recordReplicationReceipt({
      mode: 'github-push-sync',
      sourceRepo: 'craighckby-stack/dalek-caan-engine',
      targetRepo: `${rawOwner}/${rawRepo}`,
      targetBranch: rawBranch,
      commitSha: String(newCommitSha || ''),
      bundleDigest: String(newCommitSha || '').slice(0, 16),
      fileCount: treeItems.length,
      secretScanPassed: true,
      v1GatePassed: true,
      verified: true,
      detail: `Backup-committed ${treeItems.length}/${ENHANCEMENT_FILES.length} core files to ${rawOwner}/${rawRepo}@${rawBranch}.`,
    });

    return NextResponse.json({
      success: true,
      pushed: treeItems.length,
      failed: pushDetails.filter((d) => !d.success).length,
      total: ENHANCEMENT_FILES.length,
      commitSha: newCommitSha,
      summary: `${treeItems.length}/${ENHANCEMENT_FILES.length} active system files securely backup-committed to ${rawOwner}/${rawRepo}@${rawBranch} under single commit: ${newCommitSha.slice(0, 7)}`,
      results: pushDetails.map((d) => ({ file: d.file, success: d.success, error: d.error })),
    });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    const errorId = crypto.randomUUID() || Date.now().toString(36);
    console.error(`[PUSH-ENHANCEMENTS-${errorId}] Error:`, {
      message: errorMessage,
      type: error instanceof Error ? error.constructor.name : typeof error,
      timestamp: new Date().toISOString(),
    });
    return NextResponse.json(
      { error: 'Internal server error', errorId, details: process.env.NODE_ENV === 'development' ? errorMessage : undefined },
      { status: 500 }
    );
  }
}
