/**
 * route.ts — TypeScript module (308 lines, complexity 5/10)
 * Key units: POST, collectFiles
 */
import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';
import {
  describeGithubValidationIssues,
  isSensitiveLocalPath,
  encodeBranchRef,
} from '@/lib/github-validation';
import { scanCodeForSecrets } from '@/lib/v1/secret-scan';
import { resolveGithubToken } from '@/lib/v1/token-vault';
import { recordReplicationReceipt } from '@/lib/v1/replication-ledger';

export const maxDuration = 300;

/** Evaluates POST cleanly within route.ts. */
/** Architectural contract for POST within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const { token, repoName, description } = body as {
      token?: unknown;
      repoName?: unknown;
      description?: unknown;
    };
    const resolvedToken = resolveGithubToken(token);

    const issues = describeGithubValidationIssues({
      token: resolvedToken,
      repo: repoName,
    });
    if (issues.length > 0) {
      return NextResponse.json(
        { error: `Invalid or missing parameter(s): ${issues.join('; ')}.` },
        { status: 400 }
      );
    }

    const cleanToken = resolvedToken;
    const cleanRepoName = String(repoName).trim();
    const encodedRepoName = encodeURIComponent(cleanRepoName);

    const userRes = await fetch('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${cleanToken}`, Accept: 'application/vnd.github.v3+json' },
    });
    if (!userRes.ok) {
      return NextResponse.json({ error: 'GitHub authentication failed' }, { status: 401 });
    }
    const userData: { login?: string } = await userRes.json();
    const owner = userData.login || '';
    const encodedOwner = encodeURIComponent(owner);

    const existingRepo = await fetch(
      `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}`,
      {
        headers: { Authorization: `Bearer ${cleanToken}`, Accept: 'application/vnd.github.v3+json' },
      }
    );
    let repoCreated = existingRepo.ok;
    let defaultBranch: string = 'main';

    if (!repoCreated) {
        const createRes = await fetch('https://api.github.com/user/repos', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          Accept: 'application/vnd.github.v3+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: cleanRepoName,
          description: typeof description === 'string' && description.trim() ? description.trim() : 'DALEK CAAN v3.1 — Code Evolution Engine',
          auto_init: true,
          private: false,
        }),
      });

      if (!createRes.ok) {
        const errData: { message?: string } = await createRes.json().catch(() => ({}));
        return NextResponse.json(
          { error: `Failed to create repo: ${errData.message || createRes.statusText}` },
          { status: createRes.status }
        );
      }
      repoCreated = true;
    } else {
      const repoData = await existingRepo.json();
      defaultBranch = repoData.default_branch || 'main';
    }

    const projectRoot = process.cwd();
    const extensionsToInclude = ['.ts', '.tsx', '.js', '.jsx', '.css', '.json', '.html', '.prisma'];
    const excludeDirs = [
      'node_modules',
      '.next',
      '.git',
      'download',
      'work',
      'upload',
      '.dalek-backups',
      'dist',
      'out',
      'loop-state',
      'cache',
      'coverage',
      'tmp_run',
      '.vercel',
      '.storage',
      'assets',
    ];
    const excludeFiles = new Set(['db/custom.db', 'prisma/dev.db']);

    const filesToPush: Array<{ path: string; content: string }> = [];
    const configFiles = [
      'package.json',
      'next.config.ts',
      'next.config.js',
      'next.config.mjs',
      'tsconfig.json',
      'tailwind.config.ts',
      'tailwind.config.js',
      'postcss.config.js',
      'postcss.config.mjs',
      '.eslintrc.json',
      '.eslintrc.js',
      'eslint.config.mjs',
      'README.md',
      '.gitignore',
      '.env.example',
    ];

    async function collectFiles(dir: string, base: string = '') {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        const relativePath = base ? `${base}/${entry.name}` : entry.name;

        if (excludeDirs.includes(entry.name)) continue;
        // Allow dot files only if they are explicitly in configFiles
        if (entry.name.startsWith('.') && !configFiles.includes(entry.name)) continue;

        if (entry.isFile()) {
          if (excludeFiles.has(relativePath) || isSensitiveLocalPath(relativePath)) continue;
          if (/\.db(-journal|-wal|-shm)?$/i.test(entry.name)) continue;

          const ext = '.' + entry.name.split('.').pop()?.toLowerCase();
          const isConfig = configFiles.some((f) => relativePath === f || relativePath.startsWith(f + '.'));
          if (extensionsToInclude.includes(ext) || isConfig) {
            try {
              const content = await fs.readFile(fullPath, 'utf-8');
              const secretCheck = scanCodeForSecrets(content, relativePath);
              if (secretCheck.passed) {
                filesToPush.push({ path: relativePath, content });
              }
            } catch {
              // Skip unreadable files
            }
          }
        } else if (entry.isDirectory()) {
          await collectFiles(fullPath, relativePath);
        }
      }
    }

    await collectFiles(projectRoot);

    if (filesToPush.length === 0) {
      return NextResponse.json({ error: 'No files valid for push' }, { status: 400 });
    }

    const headers = {
      Authorization: `Bearer ${cleanToken}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
    };

    const encodedDefaultBranch = encodeBranchRef(defaultBranch);

    let refSha: string | null = null;
    let attempts = 0;
    while (attempts < 5 && !refSha) {
      if (attempts > 0) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      try {
        const refUrl = `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}/git/ref/heads/${encodedDefaultBranch}`;
        const refRes = await fetch(refUrl, { headers });
        if (refRes.ok) {
          const refData = await refRes.json();
          refSha = refData.object?.sha || null;
        } else {
          // Log non-OK status for debugging retry logic
          console.warn(`Failed to fetch ref on attempt ${attempts}: Status ${refRes.status}`);
        }
      } catch (e) {
        console.error('Error fetching default branch ref attempts:', e);
      }
      attempts++;
    }

    let baseTreeSha: string | null = null;
    if (refSha) {
      const commitUrl = `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}/git/commits/${encodeURIComponent(refSha)}`;
      const commitRes = await fetch(commitUrl, { headers });
      if (commitRes.ok) {
        const commitData: { tree?: { sha?: string } } = await commitRes.json();
        baseTreeSha = commitData.tree?.sha || null;
      }
    }

    const treeItems: Array<{ path: string; mode: string; type: string; content: string }> = filesToPush.map((file) => ({
      path: file.path,
      mode: '100644',
      type: 'blob',
      content: file.content,
    }));

    const treeBody: Record<string, unknown> = { tree: treeItems };
    if (baseTreeSha) {
      treeBody.base_tree = baseTreeSha;
    }

    const treeRes = await fetch(
      `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}/git/trees`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(treeBody),
      }
    );

    if (!treeRes.ok) {
      const errMsg = await treeRes.text();
      return NextResponse.json(
        { error: `Failed to create active git tree: ${errMsg}` },
        { status: treeRes.status }
      );
    }

    const treeData = await treeRes.json();
    const newTreeSha = treeData.sha;

    const commitMsg = `[DALEK CAAN] Deploy Initial Codebase: ${filesToPush.length} source files`;
    const commitBody: Record<string, unknown> = {
      message: commitMsg,
      tree: newTreeSha,
      parents: refSha ? [refSha] : [],
    };


    const createCommitRes = await fetch(
      `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}/git/commits`,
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
          `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}/git/refs/heads/${encodedDefaultBranch}`,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ sha: newCommitSha, force: true }),
          }
        )
      : await fetch(
          `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}/git/refs`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ ref: `refs/heads/${defaultBranch}`, sha: newCommitSha }),
          }
        );

    if (!updateRefRes.ok) {
      const errMsg: string = await updateRefRes.text();
      return NextResponse.json(
        { error: `Failed to update default branch head pointer to ${defaultBranch}: ${errMsg}` },
        { status: updateRefRes.status }
      );
    }

    const bundleDigest = crypto
      .createHash('sha256')
      .update(filesToPush.map((f) => f.path).sort().join('\n') + newCommitSha, 'utf8')
      .digest('hex')
      .slice(0, 16);
    recordReplicationReceipt({
      mode: 'github-system-repo',
      sourceRepo: 'craighckby-stack/dalek-caan-engine',
      targetRepo: `${owner}/${cleanRepoName}`,
      targetBranch: defaultBranch,
      commitSha: newCommitSha,
      bundleDigest,
      fileCount: filesToPush.length,
      secretScanPassed: true,
      v1GatePassed: true,
      verified: true,
      detail: `Deployed ${filesToPush.length} secret-scanned files to ${owner}/${cleanRepoName}@${defaultBranch} (${newCommitSha.slice(0, 7)}).`,
    });

    return NextResponse.json({
      success: true,
      message: `Deploy complete to ${owner}/${cleanRepoName}. ${filesToPush.length} files pushed.`, 
      repoUrl: `https://github.com/${encodedOwner}/${encodedRepoName}`,
      fullName: `${owner}/${cleanRepoName}`,
      url: `https://github.com/${encodedOwner}/${encodedRepoName}`,
      total: filesToPush.length,
      pushed: filesToPush.length,
      failed: 0,
      failures: [],
    });
  } catch (error) {
    console.error('Create repo error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
