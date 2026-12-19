import { NextRequest, NextResponse } from 'next/server';
import {
  isValidGitSha,
  sanitizeRepoFilePath,
  encodeRepoFilePath,
  encodeBranchRef,
  describeGithubValidationIssues,
} from '@/lib/github-validation';
import { scanCommitMessage } from '@/lib/v1/secret-scan';
import { resolveGithubToken } from '@/lib/v1/token-vault';
import { validateCommitPayload } from '@/lib/v1/commit-guard';

async function getFileSha(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  cleanPath: string
): Promise<{ sha: string | null; status: number; error?: string }> {
  try {
    const encodedPath = encodeRepoFilePath(cleanPath);
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeBranchRef(branch)}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.v3+json',
      },
    });
    if (res.ok) {
      const data = await res.json();
      return { sha: typeof data.sha === 'string' ? data.sha : null, status: res.status };
    }
    if (res.status === 404) {
      return { sha: null, status: 404 };
    }
    const errText = await res.text().catch(() => res.statusText);
    console.error(`Failed to fetch SHA for ${owner}/${repo}/${cleanPath}: Status ${res.status}`);
    return { sha: null, status: res.status, error: errText || `HTTP ${res.status}` };
  } catch (error) {
    console.error('Error fetching file SHA:', error);
    return {
      sha: null,
      status: 500,
      error: error instanceof Error ? error.message : 'Network error checking target file',
    };
  }
}

/** Evaluates POST cleanly within route.ts. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const { token, owner, repo, branch, path: filePath, content, originalContent, sha, commitMessage, allowNewFile }
    = body as {
      token?: unknown;
      owner?: unknown;
      repo?: unknown;
      branch?: unknown;
      path?: unknown;
      content?: unknown;
      originalContent?: unknown;
      sha?: unknown;
      commitMessage?: unknown;
      allowNewFile?: unknown;
    };

  const canCreateNewFile = allowNewFile === true;

  const resolvedToken = resolveGithubToken(token);

  const issues = describeGithubValidationIssues({
    token: resolvedToken,
    owner,
    repo,
    branch,
    filePath,
    checkSensitivePath: true,
  });
  
  if (typeof content !== 'string') {
    issues.push('content (must be a string)');
    return NextResponse.json(
      { error: 'Content must be a string.' },
      { status: 400 }
    );
  }

  const cleanPath = sanitizeRepoFilePath(filePath);
  if (issues.length > 0 || !cleanPath || typeof content !== 'string') {
    return NextResponse.json(
      { error: `Invalid or missing parameter(s): ${issues.join('; ')}.` },
      { status: 400 }
    );
  }

  const cleanToken = resolvedToken;
  const cleanOwner = String(owner).trim();
  const cleanRepo = String(repo).trim();
  const cleanBranch = String(branch).trim();

  const messageText = typeof commitMessage === 'string' && commitMessage.trim()
    ? commitMessage.trim()
    : `[DALEK CAAN] Mutate ${cleanPath}`;

  const commitCheck = validateCommitPayload({
    filePath: cleanPath,
    content,
    originalContent: typeof originalContent === 'string' ? originalContent : undefined,
  });
  if (!commitCheck.passed) {
    return NextResponse.json(
      { error: `V1 Pre-Commit Guard blocked write: ${commitCheck.reasons.join(' | ')}` },
      { status: 400 }
    );
  }

  let finalSha: string | null = isValidGitSha(sha) ? sha.trim() : null;
  if (!finalSha) {
    const shaLookup = await getFileSha(cleanToken, cleanOwner, cleanRepo, cleanBranch, cleanPath);
    if (shaLookup.error) {
      return NextResponse.json(
        { error: `GitHub API error verifying "${cleanPath}": ${shaLookup.error}` },
        { status: shaLookup.status }
      );
    }
    finalSha = shaLookup.sha;
  }

  if (!finalSha && !canCreateNewFile) {
    return NextResponse.json(
      {
        error: `Strict path lock blocked creation of new file "${cleanPath}" on "${cleanBranch}". Pass allowNewFile: true only for explicit manual file creation.`,
      },
      { status: 400 }
    );
  }

  const encodedPath = encodeRepoFilePath(cleanPath);
  const url = `https://api.github.com/repos/${encodeURIComponent(cleanOwner)}/${encodeURIComponent(cleanRepo)}/contents/${encodedPath}`;

  const msgScan = scanCommitMessage(messageText);
  if (!msgScan.passed) {
    return NextResponse.json(
      { error: `V1 Secret Scan blocked commit message: ${msgScan.summary}` },
      { status: 400 }
    );
  }

  const performPut = async (shaToUse: string | null) => {
    const bodyPayload: Record<string, unknown> = {
      message: messageText,
      content: Buffer.from(content, 'utf-8').toString('base64'),
      branch: cleanBranch,
    };
    if (shaToUse) {
      bodyPayload.sha = shaToUse;
    }
    return fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        Accept: 'application/vnd.github.v3+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
    });
  };

  let res = await performPut(finalSha);

  if (res.status === 409) {
    const latestShaLookup = await getFileSha(cleanToken, cleanOwner, cleanRepo, cleanBranch, cleanPath);
    if (!latestShaLookup.error && latestShaLookup.sha && latestShaLookup.sha !== finalSha) {
      finalSha = latestShaLookup.sha;
      res = await performPut(finalSha);
    }
  }

  if (!res.ok) {
    const err = await res.text();
    return NextResponse.json(
      { error: `GitHub API error: ${err}` },
      { status: res.status }
    );
  }

  const data = await res.json();

  return NextResponse.json({
    success: true,
    commitSha: data.commit?.sha,
    contentSha: data.content?.sha,
    commitUrl: data.commit?.html_url,
  });
}