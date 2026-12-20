/**
 * route.ts — TypeScript module (228 lines, complexity 4/10)
 * Key units: POST
 */
import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import { existsSync } from 'fs';
import path from 'path';
import { db } from '@/lib/db';
import {
  describeGithubValidationIssues,
  sanitizeRepoFilePath,
  encodeRepoFilePath,
  encodeBranchRef,
  resolveConfinedRebootPath,
} from '@/lib/github-validation';
import { resolveGithubToken } from '@/lib/v1/token-vault';

export const maxDuration = 120;

interface RebootFileResult {
  file: string;
  status: 'updated' | 'skipped' | 'error';
  backup?: string;
  error?: string;
}

/** Evaluates POST cleanly within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid JSON request body. Expected object.' }, { status: 400 });
    }

    const { token, owner, repo, branch, sessionId } = body as { token: string; owner: string; repo: string; branch: string; sessionId?: string };
    if (!token || !owner || !repo || !branch) {
      return NextResponse.json({ error: 'Missing required parameters: token, owner, repo, and branch are required.' }, { status: 400 });
    }
    const resolvedToken = await resolveGithubToken(token);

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

    const cleanToken = resolvedToken;
    const cleanOwner = encodeURIComponent(String(owner).trim());
    const cleanRepo = encodeURIComponent(String(repo).trim());
    const cleanBranch = String(branch).trim();
    const encodedBranch = encodeBranchRef(cleanBranch);

    // Step 1: Find all applied mutations from BRAIN session
    let mutatedFiles: string[] = [];

    if (typeof sessionId === 'string' && sessionId.trim()) {
      try {
        const mutations = await db.mutationHistory.findMany({
          where: {
            sessionId: sessionId.trim(),
            status: 'applied',
          },
          orderBy: { createdAt: 'desc' },
          select: { filePath: true },
        });
        mutatedFiles = mutations.map((m) => m.filePath);
      } catch {
        // BRAIN DB may not be available — fall back to scanning the repo
      }
    }

    // If no session mutations found, fetch allowed source files from the repo
    if (mutatedFiles.length === 0) {
      const treeUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/git/trees/${encodedBranch}?recursive=1`;
      const treeRes = await fetch(treeUrl, {
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          Accept: 'application/vnd.github.v3+json',
        },
      });

      if (treeRes.ok) {
        const treeData = await treeRes.json();
        const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.css', '.json', '.html'];
        const sourceFiles = (Array.isArray(treeData.tree) ? treeData.tree : [])
          .filter((item: { type?: string; path?: string }) => {
            if (item.type !== 'blob' || typeof item.path !== 'string') return false;
            if (
              item.path.includes('node_modules/') ||
              item.path.includes('.next/') ||
              item.path.includes('.git/')
            ) {
              return false;
            }
            const ext = '.' + item.path.split('.').pop()?.toLowerCase();
            return (
              sourceExtensions.includes(ext) ||
              [
                'next.config',
                'package.json',
                'tsconfig.json',
                'tailwind.config',
                'postcss.config',
                '.eslintrc',
                'eslint.config',
              ].some((k) => item.path === k || item.path!.startsWith(k + '.'))
            );
          })
          .map((item: { path: string }) => item.path);
        mutatedFiles = sourceFiles;
      }
    }

    // Step 2: Create confined backup directory
    const projectRoot = process.cwd();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const backupDir = path.resolve(projectRoot, '.dalek-backups', `pre-reboot-${timestamp}`);
    await fs.mkdir(backupDir, { recursive: true });

    // Step 3: Download allowed repo files and write safely within project root
    const results: RebootFileResult[] = [];
    let updated = 0;
    let failed = 0;
    let skippedCount = 0;
    const rateDelay = 300;
    const uniqueFiles = Array.from(new Set(mutatedFiles));

    for (let i = 0; i < uniqueFiles.length; i++) {
      const rawFilePath = uniqueFiles[i];
      const cleanPath = sanitizeRepoFilePath(rawFilePath);
      const localPath = cleanPath ? resolveConfinedRebootPath(projectRoot, cleanPath) : null;

      if (!cleanPath || !localPath) {
        results.push({ file: String(rawFilePath), status: 'skipped' });
        skippedCount++;
        continue;
      }

      const backupPath = path.resolve(backupDir, cleanPath);
      if (!backupPath.startsWith(backupDir + path.sep)) {
        results.push({ file: cleanPath, status: 'skipped' });
        skippedCount++;
        continue;
      }

      try {
        if (i > 0) await new Promise((r) => setTimeout(r, rateDelay));

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        let fileRes: Response;
        try {
          const fileUrl = `https://api.github.com/repos/${cleanOwner}/${cleanRepo}/contents/${encodeRepoFilePath(cleanPath)}?ref=${encodedBranch}`;
          fileRes = await fetch(fileUrl, {
            headers: {
              Authorization: `Bearer ${cleanToken}`,
              Accept: 'application/vnd.github.v3+json',
            },
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeout); // Ensure timeout is always cleared regardless of success/failure of fetch
        }

        if (!fileRes.ok) {
          results.push({ file: cleanPath, status: 'error', error: `GitHub API returned ${fileRes.status}` });
          failed++;
          continue;
        }

        const fileData = await fileRes.json();
        if (fileData.encoding !== 'base64' || !fileData.content) {
          results.push({ file: cleanPath, status: 'skipped', error: 'Binary or empty file' });
          skippedCount++;
          continue;
        }

        const newContent = Buffer.from(fileData.content, 'base64').toString('utf-8');

        if (existsSync(localPath)) {
          await fs.mkdir(path.dirname(backupPath), { recursive: true });
          await fs.copyFile(localPath, backupPath);

          const existingContent = await fs.readFile(localPath, 'utf-8');
          if (existingContent === newContent) {
            results.push({ file: cleanPath, status: 'skipped', backup: backupPath });
            skippedCount++;
            continue;
          }
        }

        await fs.mkdir(path.dirname(localPath), { recursive: true });
        await fs.writeFile(localPath, newContent, 'utf-8');
        updated++;

        results.push({ file: cleanPath, status: 'updated' });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Unknown error during file processing';
        results.push({ file: cleanPath, status: 'error', error: errMsg });
        failed++;
      }
    }

    return NextResponse.json({
      success: true,
      message: `Reboot complete. ${updated} files updated, ${skippedCount} skipped, ${failed} failed.`, 
      results,
      total: uniqueFiles.length,
      updated,
      failed,
      skipped: skippedCount,
      backupDir: `.dalek-backups/pre-reboot-${timestamp}`, 
    });
  } catch (error) {
    console.error('Reboot critical failure:', error);
    const errorMessage = error instanceof Error ? error.message : 'A critical, unhandled error occurred during reboot processing.';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
