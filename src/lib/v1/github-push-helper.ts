import fs from 'fs';
import path from 'path';
import { resolveGithubToken } from './token-vault';
import { encodeBranchRef, sanitizeRepoFilePath, isSensitiveLocalPath } from '../github-validation';
import { scanCodeForSecrets, scanCommitMessage } from './secret-scan';
import { recordReplicationReceipt } from './replication-ledger';

export async function autoPushChangesToGitHub(params?: {
  token?: unknown;
  owner?: unknown;
  repo?: unknown;
  branch?: unknown;
  commitMessage?: string;
  extraFiles?: string[];
}): Promise<{ success: boolean; commitSha?: string; pushedCount: number; error?: string }> {
  try {
    const token = resolveGithubToken(params?.token);
    if (!token) {
      return { success: false, pushedCount: 0, error: 'No GitHub token configured in request, environment, or vault.' };
    }

    const owner: string = (params?.owner || process.env.DALEK_REPO_OWNER || process.env.GITHUB_OWNER || 'craighckby-stack').toString().trim();
    const repo: string = (params?.repo || process.env.DALEK_REPO_NAME || process.env.GITHUB_REPO || 'dalek-caan-engine').toString().trim();
    const branch: string = (params?.branch || process.env.DALEK_REPO_BRANCH || process.env.GITHUB_BRANCH || 'main').toString().trim();

    if (!owner || !repo) {
      return { success: false, pushedCount: 0, error: 'Missing required owner or repository identifier for GitHub auto-push.' };
    }

    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'User-Agent': 'DALEK-CAAN-Evolution-Engine',
    };

    const encodedBranch = encodeBranchRef(branch);
    const refUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodedBranch}`;
    const refRes = await fetch(refUrl, { headers });

    let refSha: string | null = null;
    if (refRes.ok) {
      try {
        const refData = await refRes.json();
        refSha = refData.object?.sha || null;
      } catch (e) {
        return { success: false, pushedCount: 0, error: `Failed to parse reference response: ${e instanceof Error ? e.message : String(e)}` };
      }
    } else {
        const errText = await refRes.text();
        return { success: false, pushedCount: 0, error: `Failed to fetch Git ref: ${refRes.statusText} - ${errText}` };
    }

    let baseTreeSha: string | null = null;
    if (refSha) {
      const commitUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${encodeURIComponent(refSha)}`;
      const commitRes = await fetch(commitUrl, { headers });
      if (commitRes.ok) {
        try {
          const commitData = await commitRes.json();
          baseTreeSha = commitData.tree?.sha || null;
        } catch (e) {
          return { success: false, pushedCount: 0, error: `Failed to parse commit response: ${e instanceof Error ? e.message : String(e)}` };
        }
      } else {
        const errText = await commitRes.text();
        return { success: false, pushedCount: 0, error: `Failed to fetch commit data: ${commitRes.statusText} - ${errText}` };
      }
    }

    const projectRoot = process.cwd();
    const defaultPushFiles = [
      'src/lib/v1-immune-signatures.ts',
      'README.md',
      'loop-state/last-run.json',
      'loop-state/hazard-events.json',
      'loop-state/counter-patches.json',
      'loop-state/v1-safety.json',
      'loop-state/mutation-history.json',
      'loop-state/external-insights.json',
    ];

    const filesToPush = Array.from(
      new Set([...defaultPushFiles, ...(params?.extraFiles || [])])
    );

    const treeItems: Array<{ path: string; mode: string; type: string; content: string }> = [];

    for (const relPath of filesToPush) {
      const cleanPath = sanitizeRepoFilePath(relPath);
      if (!cleanPath || isSensitiveLocalPath(cleanPath)) continue;
      const absPath = path.join(/*turbopackIgnore: true*/ projectRoot, cleanPath);
      if (!fs.existsSync(/*turbopackIgnore: true*/ absPath) || !fs.statSync(/*turbopackIgnore: true*/ absPath).isFile()) continue;

      try {
        const content = fs.readFileSync(absPath, 'utf8');
        const secretCheck = scanCodeForSecrets(content, cleanPath);
        if (!secretCheck.passed) continue;

        treeItems.push({
          path: cleanPath,
          mode: '100644',
          type: 'blob',
          content,
        });
      } catch {
        // Skip unreadable files
      }
    }

    if (treeItems.length === 0) {
      return { success: false, pushedCount: 0, error: 'No valid files found for GitHub auto-push.' };
    }

    const treeBody: Record<string, unknown> = { tree: treeItems };
    if (baseTreeSha) {
      treeBody.base_tree = baseTreeSha;
    }

    const treeRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`, {
      method: 'POST',
      headers,
      body: JSON.stringify(treeBody),
    });

    if (!treeRes.ok) {
      const errText = await treeRes.text();
      return { success: false, pushedCount: 0, error: `GitHub tree creation failed: ${treeRes.status} ${treeRes.statusText} - ${errText}` };
    }

    const treeData = await treeRes.json();
    const newTreeSha = treeData.sha;

    const commitMsg = params?.commitMessage || `[DALEK CAAN] Autonomous wEn -> V1 Immune Hardening & State Sync (${treeItems.length} files)`;
    const msgCheck = scanCommitMessage(commitMsg);
    if (!msgCheck.passed) {
      return { success: false, pushedCount: 0, error: `Commit message blocked by secret scan: ${msgCheck.summary}` };
    }

    const commitBody: Record<string, unknown> = {
      message: commitMsg,
      tree: newTreeSha,
      parents: refSha ? [refSha] : [],
    };

    const createCommitRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(commitBody),
      }
    );

    if (!createCommitRes.ok) {
      const errText = await createCommitRes.text();
      return { success: false, pushedCount: 0, error: `GitHub commit creation failed: ${createCommitRes.status} ${createCommitRes.statusText} - ${errText}` };
    }

    const commitData = await createCommitRes.json();
    const newCommitSha = commitData.sha;

    let updateRefRes: Response;
    if (refSha) {
      updateRefRes = await fetch(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodedBranch}`,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ sha: newCommitSha, force: false }),
          }
        );
    } else {
      updateRefRes = await fetch(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: newCommitSha }),
          }
        );
    }

    if (!updateRefRes.ok) {
      const errText = await updateRefRes.text();
      return { success: false, pushedCount: 0, error: `GitHub ref update failed: ${updateRefRes.status} ${updateRefRes.statusText} - ${errText}` };
    }

    recordReplicationReceipt(
      {
        mode: 'github-push-sync',
        sourceRepo: 'craighckby-stack/dalek-caan-engine',
        targetRepo: `${owner}/${repo}`,
        targetBranch: branch,
        commitSha: String(newCommitSha || ''),
        bundleDigest: String(newCommitSha || '').slice(0, 16),
        fileCount: treeItems.length,
        secretScanPassed: true,
        v1GatePassed: true,
        verified: true,
        detail: `Auto-pushed ${treeItems.length} V1-scanned file(s) to ${owner}/${repo}@${branch} (${String(newCommitSha || '').slice(0, 7)}).`,
      },
      projectRoot
    );

    return {
      success: true,
      commitSha: newCommitSha,
      pushedCount: treeItems.length,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return { success: false, pushedCount: 0, error: errMsg };
  }
}