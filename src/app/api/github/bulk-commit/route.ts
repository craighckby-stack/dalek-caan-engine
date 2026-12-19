/**
 * route.ts — TypeScript module (290 lines, complexity 4/10)
 * Key units: POST
 */
import { NextRequest, NextResponse } from 'next/server';
import {
  sanitizeRepoFilePath,
  encodeBranchRef,
  encodeRepoFilePath,
  isSensitiveLocalPath,
  describeGithubValidationIssues,
} from '@/lib/github-validation';
import { scanCommitMessage } from '@/lib/v1/secret-scan';
import { resolveGithubToken } from '@/lib/v1/token-vault';
import { validateCommitPayload } from '@/lib/v1/commit-guard';

export const maxDuration = 300;

interface CommittableFile {
  path: string;
  content: string;
  originalContent?: string;
}

/** Evaluates POST cleanly within route.ts. */
/** Architectural contract for POST within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const { token, owner, repo, branch, files, commitMessage, allowNewFiles } = body as { token?: string; owner: string; repo: string; branch: string; files?: CommittableFile[]; commitMessage?: string; allowNewFiles?: boolean };
    const canCreateNewFiles = allowNewFiles === true;
    const resolvedToken = resolveGithubToken(token);
    if (!resolvedToken || !owner || !repo || !branch) {
      return NextResponse.json({ error: 'Missing required parameters: token, owner, repo, or branch.' }, { status: 400 });
    }

    const issues = describeGithubValidationIssues({
      token: resolvedToken,
      owner,
      repo,
      branch,
    });
    if (issues.length > 0) {
      return NextResponse.json(
        { error: `Invalid or missing parameter(s): ${issues.join('; ')}.` },
        { status: 400 }
      );
    }

    if (!Array.isArray(files) || files.length === 0) {
      return NextResponse.json(
        { error: 'No files provided for bulk committing. Collect approved mutations first.' },
        { status: 400 }
      );
    }

    const sanitizedFiles: CommittableFile[] = [];
    for (const f of files) {
      if (!f || typeof f !== 'object') {
        return NextResponse.json({ error: 'Invalid file entry in bulk commit payload.' }, { status: 400 });
      }
      const rec = f as { path: string; content: string; originalContent?: unknown };
      const pathValue = rec.path;
      const contentValue = rec.content;

      if (typeof pathValue !== 'string' || typeof contentValue !== 'string') {
        return NextResponse.json({ error: 'File entry must have string path and content.' }, { status: 400 });
      }
      const cleanPath = sanitizeRepoFilePath(pathValue);
      if (!cleanPath || isSensitiveLocalPath(cleanPath)) {
        return NextResponse.json(
          { error: `Invalid or disallowed file entry: ${cleanPath}` },
          { status: 400 }
        );
      }
      const commitCheck = validateCommitPayload({
        filePath: cleanPath,
        content: contentValue,
        originalContent: typeof rec.originalContent === 'string' ? rec.originalContent : undefined,
      });
      if (!commitCheck.passed) {
        return NextResponse.json(
          { error: `V1 Pre-Commit Guard blocked "${cleanPath}": ${commitCheck.reasons.join(' | ')}` },
          { status: 400 }
        );
      }
      sanitizedFiles.push({ path: cleanPath, content: contentValue });
    }

    const defaultCommitMsg = `[DALEK CAAN] Bulk Commit: Staged system evolution of ${sanitizedFiles.length} file${sanitizedFiles.length > 1 ? 's' : ''}`;
    const resolvedCommitMsg =
      typeof commitMessage === 'string' && commitMessage.trim() ? commitMessage.trim() : defaultCommitMsg;
    const msgScan = scanCommitMessage(resolvedCommitMsg);
    if (!msgScan.passed) {
      return NextResponse.json(
        { error: `V1 Secret Scan blocked commit message: ${msgScan.summary}` },
        { status: 400 }
      );
    }

    const cleanToken = resolvedToken;
    const rawOwner = String(owner).trim();
    const rawRepo = String(repo).trim();
    const rawBranch = String(branch).trim();
    const cleanOwner = encodeURIComponent(rawOwner);
    const cleanRepo = encodeURIComponent(rawRepo);
    const encodedBranch = encodeBranchRef(rawBranch);

    const headers = {
      Authorization: `Bearer ${cleanToken}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
    };

    const verifyRepoRes = await fetch(`https://api.github.com/repos/${cleanOwner}/${cleanRepo}`, {
      headers,
    });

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
        console.error('Failed to create missing repo in bulk commit:', { repo: rawRepo, error: createErr });
        return NextResponse.json(
          { error: `Failed to auto-create missing repository ${rawRepo}. Check permissions/token. Details: ${createErr}` },
          { status: 400 }
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }

    const refUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/ref/heads/${encodedBranch}`;
    const refRes = await fetch(refUrl, { headers });

    if (!refRes.ok) {
      const err = await refRes.text();
      return NextResponse.json(
        { error: `Could not fetch branch ref: ${err}` },
        { status: refRes.status }
      );
    }

    const refData = await refRes.json();
    const latestCommitSha = refData.object?.sha;

    if (!latestCommitSha) {
      return NextResponse.json(
        { error: 'Could not resolve latest commit SHA from branch.' },
        { status: 500 }
      );
    }

    const commitUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/commits/${encodeURIComponent(latestCommitSha)}`;
    const commitRes = await fetch(commitUrl, { headers });

    if (!commitRes.ok) {
      const err = await commitRes.text();
      return NextResponse.json(
        { error: `Could not fetch commit details: ${err}` },
        { status: commitRes.status }
      );
    }

    const commitData = await commitRes.json();
    const baseTreeSha = commitData.tree?.sha;

    if (!baseTreeSha) {
      return NextResponse.json(
        { error: 'Could not resolve base tree SHA.' },
        { status: 500 }
      );
    }

    if (!canCreateNewFiles) {
      const missingPaths: string[] = [];
      for (const file of sanitizedFiles) {
        const checkUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/contents/${encodeRepoFilePath(file.path)}?ref=${encodedBranch}`;
        const checkRes = await fetch(checkUrl, { headers });
        if (checkRes.status === 404) {
          missingPaths.push(file.path);
        } else if (!checkRes.ok) {
          const errText = await checkRes.text().catch(() => checkRes.statusText);
          return NextResponse.json(
            { error: `GitHub API error verifying "${file.path}": ${errText}` },
            { status: checkRes.status }
          );
        }
      }
      if (missingPaths.length > 0) {
        return NextResponse.json(
          {
            error: `Strict path lock blocked bulk commit containing new file(s): ${missingPaths.join(', ')}. Pass allowNewFiles: true only for explicit manual creation.`,
          },
          { status: 400 }
        );
      }
    }

    const treeUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/trees`;
    const blobUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/blobs`;

    const blobPromises = sanitizedFiles.map(async (file) => {
      // Ensure Node Buffer usage is wrapped or replaced if running in strict Edge Runtime.
      // Assuming standard Node/V8 compatibility for now but using try/catch around encoding.
      let base64Content; 
      try {
        // Relying on global Buffer or polyfill/runtime availability (Node/V8). If running in pure Edge, direct Buffer use fails.
        // Ensure file.content is standard UTF-8 string before encoding.
        base64Content = Buffer.from(file.content, 'utf-8').toString('base64');
      } catch (e) {
        throw new Error(`Encoding failure for file ${file.path}: ${e instanceof Error ? e.message : String(e)}`);
      }
      
      const blobRes = await fetch(blobUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          content: base64Content,
          encoding: 'base64',
        }),
      });

      if (!blobRes.ok) {
        const errMsg = await blobRes.text();
        throw new Error(`Failed to create git blob for file ${file.path}: ${errMsg}`);
      }

      const blobData = await blobRes.json();
      if (!blobData.sha) {
        throw new Error(`Git blob API did not return SHA for file ${file.path}`);
      }

      return {
        path: file.path,
        mode: '100644',
        type: 'blob',
        sha: blobData.sha,
      };
    });

    let treeItems;
    try {
      treeItems = await Promise.all(blobPromises);
    } catch (blobErr: unknown) {
      const msg = blobErr instanceof Error ? blobErr.message : 'Failed during file blob generation.';
      return NextResponse.json({ error: msg }, { status: 500 });
    }

    const treeRes = await fetch(treeUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        base_tree: baseTreeSha,
        tree: treeItems,
      }),
    });

    if (!treeRes.ok) {
      const err = await treeRes.text();
      return NextResponse.json(
        { error: `Could not create dynamic tree: ${err}` },
        { status: treeRes.status }
      );
    }

    const treeData = await treeRes.json();
    const newTreeSha = treeData.sha;

    if (!newTreeSha) {
      return NextResponse.json(
        { error: 'Could not create new tree SHA.' },
        { status: 500 }
      );
    }

    const createCommitUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/commits`;
    const commitBody = {
      message: resolvedCommitMsg,
      tree: newTreeSha,
      parents: [latestCommitSha],
    };

    const createCommitRes = await fetch(createCommitUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(commitBody),
    });

    if (!createCommitRes.ok) {
      const err = await createCommitRes.text();
      return NextResponse.json(
        { error: `Could not create commit resource: ${err}` },
        { status: createCommitRes.status }
      );
    }

    const createCommitData = await createCommitRes.json();
    const newCommitSha = createCommitData.sha;

    if (!newCommitSha) {
      return NextResponse.json(
        { error: 'Could not create commit.' },
        { status: 500 }
      );
    }

    const updateRefUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/refs/heads/${encodedBranch}`;
    const updateRefRes = await fetch(updateRefUrl, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        sha: newCommitSha,
        force: true,
      }),
    });

    if (!updateRefRes.ok) {
      const err = await updateRefRes.text();
      return NextResponse.json(
        { error: `Could not direct branch head reference: ${err}` },
        { status: updateRefRes.status }
      );
    }

    return NextResponse.json({
      success: true,
      commitSha: newCommitSha,
      filesCommitted: sanitizedFiles.length,
      commitUrl: `https://github.com/${cleanOwner}/${cleanRepo}/commit/${encodeURIComponent(newCommitSha)}`,
    });
  } catch (error) {
    // Enhance logging with full error details, adhering to robust service practices (like those in Distributed-Cron-Go/Wire_Entropy).
    const logError = error instanceof Error ? error.message : 'Unknown exception caught during bulk commit.';
    const errorDetails = error instanceof Error ? error.stack : String(error);
    console.error('🚨 Bulk commit API CRITICAL FAILURE:', logError, { stack: errorDetails });
    return NextResponse.json({ error: `Internal Server Error during commit process: ${logError}` }, { status: 500 });
  }
}
