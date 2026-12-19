/**
 * route.ts — TypeScript module (enhanced for maintainability, safety, and correctness)
 * Key units: POST, fetchWithTimeout, validateAndSanitizeInput, handleLargeFileRead, processFileContent
 */
import { NextRequest, NextResponse } from 'next/server';
import {
  sanitizeRepoFilePath,
  encodeRepoFilePath,
  encodeBranchRef,
  describeGithubValidationIssues,
} from '@/lib/github-validation';
import { resolveGithubToken } from '@/lib/v1/token-vault';

/**
 * Helper: Fetch with timeout support using AbortController.
 */
async function fetchWithTimeout(
  url: string,
  token: string,
  acceptHeader: string,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: acceptHeader,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Helper: Validate and sanitize request input.
 */
function validateAndSanitizeInput(
  body: Record<string, unknown>
): { cleanToken: string; cleanPath: string; issues: string[] } | null {
  const { token, owner, repo, branch, path: filePath } = body;
  const cleanToken = resolveGithubToken(token);
  const issues = describeGithubValidationIssues({
    token: cleanToken,
    owner,
    repo,
    branch,
    filePath,
  });
  const cleanPath = sanitizeRepoFilePath(filePath);

  if (issues.length > 0 || !cleanPath) {
    return null;
  }

  return { cleanToken, cleanPath, issues };
}

/**
 * Helper: Build GitHub API URL from components.
 */
function buildGithubUrl(
  owner: string,
  repo: string,
  encodedPath: string,
  branch: string
): string {
  return `https://api.github.com/repos/${encodeURIComponent(String(owner).trim())}/${encodeURIComponent(String(repo).trim())}/contents/${encodedPath}?ref=${encodeBranchRef(String(branch).trim())}`;
}

/**
 * Helper: Handle large file read with raw content retrieval.
 */
async function handleLargeFileRead(
  url: string,
  cleanToken: string,
  cleanPath: string
): Promise<NextResponse | null> {
  const rawRes = await fetchWithTimeout(url, cleanToken, 'application/vnd.github.v3.raw', 20000);
  if (!rawRes.ok) {
    const rawErr = await rawRes.text();
    return NextResponse.json(
      { error: `Large file read failed: ${rawErr}` },
      { status: rawRes.status }
    );
  }
  const textContent = await rawRes.text();
  const headUrl = url.replace('/contents/', '');
  const headRes = await fetchWithTimeout(headUrl, cleanToken, 'application/vnd.github.v3+json', 10000);
  const etag = headRes.headers.get('etag');
  const sha = etag ? etag.replace(/W\//, '').replace(/"/g, '') : '';
  const size = parseInt(headRes.headers.get('content-length') || '0', 10);
  return NextResponse.json({
    content: textContent,
    sha,
    name: cleanPath.split('/').pop() || '',
    size,
  });
}

/**
 * Helper: Process file content based on encoding and type.
 */
async function processFileContent(
  data: { encoding: string; content: string; name: string; size: number; sha: string },
  cleanPath: string
): Promise<NextResponse> {
  const buffer = Buffer.from(data.content, 'base64');
  const lowerPath = cleanPath.toLowerCase();

  try {
    if (lowerPath.endsWith('.pdf')) {
      const { PDFParse } = await import('pdf-parse');
      const parser = new PDFParse({ data: buffer });
      try {
        const pdfData = await parser.getText();
        return NextResponse.json({
          content: `[PDF CONTENT EXTRACTED]\n\n${pdfData.text}`,
          sha: data.sha,
          name: data.name,
          size: data.size,
        });
      } finally {
        await parser.destroy();
      }
    }

    if (lowerPath.endsWith('.docx')) {
      const mammoth = (await import('mammoth')).default;
      const docxData = await mammoth.extractRawText({ buffer });
      return NextResponse.json({
        content: `[DOCX CONTENT EXTRACTED]\n\n${docxData.value}`,
        sha: data.sha,
        name: data.name,
        size: data.size,
      });
    }

    if (lowerPath.endsWith('.zip')) {
      return NextResponse.json({
        content: `[ZIP FILE - CAANOT EXTRACT TEXT DIRECTLY]`,
        sha: data.sha,
        name: data.name,
        size: data.size,
      });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown document parse error';
    console.error('Failed to parse docx/pdf:', err);
    return NextResponse.json({
      content: `[ERROR PARSING DOCUMENT: ${msg}]`,
      sha: data.sha,
      name: data.name,
      size: data.size,
    });
  }

  const content = buffer.toString('utf-8');
  return NextResponse.json({
    content,
    sha: data.sha,
    name: data.name,
    size: data.size,
  });
}

/**
 * Helper: Try raw fetch fallback for non-base64 or raw text content.
 */
async function tryRawFetchFallback(
  url: string,
  cleanToken: string,
  data: { sha: string; name: string; size: number }
): Promise<NextResponse> {
  const rawRes = await fetchWithTimeout(url, cleanToken, 'application/vnd.github.v3.raw', 20000);
  if (rawRes.ok) {
    const textContent = await rawRes.text();
    return NextResponse.json({
      content: textContent,
      sha: data.sha,
      name: data.name,
      size: data.size,
    });
  }
  return NextResponse.json(
    { error: 'Unable to decode file content. File may be binary.' },
    { status: 400 }
  );
}

/** Evaluates POST cleanly within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const validation = validateAndSanitizeInput(body as Record<string, unknown>);
    if (!validation) {
      const { token, owner, repo, branch, path: filePath } = body as Record<string, unknown>;
      const resolvedToken = resolveGithubToken(token);
      const issues = describeGithubValidationIssues({
        token: resolvedToken,
        owner,
        repo,
        branch,
        filePath,
      });
      sanitizeRepoFilePath(filePath);
      return NextResponse.json(
        { error: `Invalid or missing parameter(s): ${(issues as string[]).join('; ')}.` },
        { status: 400 }
      );
    }

    const { cleanPath } = validation;
    const { token, owner, repo, branch } = body as Record<string, unknown>;
    const resolvedToken = resolveGithubToken(token);
    const encodedPath = encodeRepoFilePath(cleanPath);
    const url = buildGithubUrl(
      String(owner),
      String(repo),
      encodedPath,
      String(branch)
    );

    const metaRes = await fetchWithTimeout(url, resolvedToken, 'application/vnd.github.v3+json', 15000);

    if (!metaRes.ok) {
      if (metaRes.status === 403) {
        const result = await handleLargeFileRead(url, resolvedToken, cleanPath);
        if (result) return result;
      }
      const err = await metaRes.text();
      return NextResponse.json(
        { error: `GitHub API error: ${err}` },
        { status: metaRes.status }
      );
    }

    const data = await metaRes.json();

    if (Array.isArray(data)) {
      return NextResponse.json(
        { error: 'Selected path is a directory, not a file.' },
        { status: 400 }
      );
    }

    if (data.size && data.size >= 1000000) {
      const result = await handleLargeFileRead(url, resolvedToken, cleanPath);
      if (result) return result;
    }

    if (data.encoding === 'base64' && data.content) {
      return processFileContent(data, cleanPath);
    }

    return tryRawFetchFallback(url, resolvedToken, data);
  } catch (error) {
    console.error('Read file error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}