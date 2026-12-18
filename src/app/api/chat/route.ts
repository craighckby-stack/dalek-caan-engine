/**
 * route.ts — TypeScript module (308 lines, complexity 5/10)
 * Key units: fetchGithubFile, fetchGithubRepoTree, POST
 */
import { NextRequest, NextResponse } from 'next/server';
import { callLlmChat, extractLlmKeys } from '@/lib/llm-provider';
import { dalekBrainChat } from '@/lib/dalek-brain';
import { DALEK_CAAN_SYSTEM_PROMPT } from '@/lib/constants';
import { scrubSectionMarkers } from '@/lib/v1/prompt-scrub';
import { resolveGithubToken } from '@/lib/v1/token-vault';
import {
  buildHallucinationPromptDirective,
  hallucinationToTemperature,
  hallucinationToTopP,
} from '@/lib/v1/temperature';
import {
  validateGithubToken,
  isValidGithubOwner,
  isValidGithubRepo,
  isValidBranchName,
  sanitizeRepoFilePath,
  encodeRepoFilePath,
  encodeBranchRef,
} from '@/lib/github-validation';

async function fetchGithubFile(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  filePath: string
): Promise<string> {
  const cleanPath = sanitizeRepoFilePath(filePath);
  if (!cleanPath) return '';

  try {
    const encodedPath = encodeRepoFilePath(cleanPath);
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeBranchRef(branch)}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.v3.raw',
      },
    });
    if (res.ok) {
      const text = await res.text();
      // Enforce size limit (10MB) to prevent memory exhaustion
      const MAX_FILE_SIZE = 10 * 1024 * 1024;
      if (text.length > MAX_FILE_SIZE) {
        console.warn(`[CHAT] File ${filePath} (${text.length} bytes) exceeds limit ${MAX_FILE_SIZE / 1024 / 1024}MB, truncating.`);
        return text.slice(0, MAX_FILE_SIZE);
      }
      return text;
    } 
    
    // Handle non-OK responses
    const errorText = await res.text().catch(() => 'unable to read error response');
    console.warn(`[CHAT] Failed to fetch file ${filePath}: HTTP ${res.status} - ${errorText}`);
  } catch (err) {
    console.warn(`[CHAT] Failed to fetch raw file for path ${filePath}:`, err);
  }
  return '';
}

async function fetchGithubRepoTree(
  token: string,
  owner: string,
  repo: string,
  branch: string
): Promise<Array<{ path: string; size: number }>> {
  try {
    const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeBranchRef(branch)}?recursive=1`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.v3+json',
      },
    });
    if (!res.ok) {
      const errorText = await res.text().catch(() => 'unknown error');
      console.error(`[CHAT] GitHub API error ${res.status}: ${errorText}`);
      return [];
    }
    const data: unknown = await res.json();
    if (typeof data !== 'object' || data === null) {
      console.error('[CHAT] Invalid GitHub API response structure');
      return [];
    }
    const responseObj = data as Record<string, unknown>;
    if (!Array.isArray(responseObj.tree)) {
      console.error('[CHAT] Missing tree array in GitHub response');
      return [];
    }
    return responseObj.tree
      .filter((item: unknown): item is { type: string; path: string; size?: number } => 
        typeof item === 'object' && 
        item !== null && 
        (item as Record<string, unknown>).type === 'blob' && 
        typeof (item as Record<string, unknown>).path === 'string'
      )
      .map((item: { path: string; size?: number }) => ({
        path: item.path,
        size: typeof item.size === 'number' ? item.size : 0,
      }));
  } catch (err) {
    console.error('[CHAT] Failed to fetch github repo tree:', err);
    return [];
  }
}

/** Evaluates POST cleanly within route.ts. */
/** Architectural contract for POST within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ content: '', success: false, error: 'Invalid JSON request body' }, { status: 400 });
    }

    const { message, history, systemState, scannedFiles, apiKeys, hallucinationLevel, customSystemPrompt } =
      body as Record<string, unknown>;

    if (!message || typeof message !== 'string') {
      return NextResponse.json({ content: '', success: false, error: 'Message is required' }, { status: 400 });
    }

    const stateObj = systemState && typeof systemState === 'object' ? (systemState as Record<string, unknown>) : {};
    const repoCfg = stateObj.repoConfig && typeof stateObj.repoConfig === 'object'
      ? (stateObj.repoConfig as Record<string, unknown>)
      : {};
    const stateKeys = stateObj.apiKeys && typeof stateObj.apiKeys === 'object'
      ? (stateObj.apiKeys as Record<string, unknown>)
      : {};

    const token = resolveGithubToken(stateKeys.github);
    const owner = typeof repoCfg.owner === 'string' ? repoCfg.owner.trim() : '';
    const repo = typeof repoCfg.repo === 'string' ? repoCfg.repo.trim() : '';
    const branch = typeof repoCfg.branch === 'string' ? repoCfg.branch.trim() : '';
    const effectiveHallucination = hallucinationLevel ?? stateObj.hallucinationLevel;
    const chatTemperature = hallucinationToTemperature(effectiveHallucination, {
      stage: 'chat',
      fallbackHallucination: 60,
    });
    const chatTopP = hallucinationToTopP(effectiveHallucination, 60);
    const hallucinationDirective = buildHallucinationPromptDirective(effectiveHallucination, 'chat', 60);

    const lowerMessage = message.toLowerCase();
    const isReadmeOrAnalysis =
      lowerMessage.includes('readme') ||
      lowerMessage.includes('read me') ||
      lowerMessage.includes('analyse system') ||
      lowerMessage.includes('analyze system') ||
      lowerMessage.includes('analyse repository') ||
      lowerMessage.includes('analyze repository') ||
      lowerMessage.includes('system analysis') ||
      lowerMessage.includes('repository analysis') ||
      lowerMessage.includes('architecture overview') ||
      lowerMessage.includes('describe the project');

    let systemContext = '';
    let fetchedTreeCount = 0;
    let fetchedFilesCount = 0;

    if (
      validateGithubToken(token) &&
      isValidGithubOwner(owner) &&
      isValidGithubRepo(repo) &&
      isValidBranchName(branch)
    ) {
      if (isReadmeOrAnalysis) {
        let filesList: Array<{ path: string; size: number }> = [];

        // Safely process scannedFiles, ensuring type safety from incoming JSON body
        if (Array.isArray(scannedFiles)) {
          filesList = scannedFiles
            .filter((f): f is { path: string; size?: number } => f !== null && typeof f === 'object' && 'path' in f && typeof (f as { path: string; size?: number }).path === 'string')
            .map((f) => ({ path: f.path, size: typeof f.size === 'number' ? f.size : 0 }));
        } else {
          filesList = await fetchGithubRepoTree(token, owner, repo, branch);
        }

        fetchedTreeCount = filesList.length;

        const filteredFiles = filesList.filter((f) => {
          const base = f.path.split('/').pop()?.toLowerCase() || '';
          if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) return false;
          if (base === '.ds_store' || base === 'package-lock.json' || base === 'yarn.lock' || base === 'bun.lock') {
            return false;
          }
          const excludePatterns = [
            'node_modules/', '.git/', 'dist/', 'build/', '.next/', '__pycache__/', '.svn/',
          ];
          return !excludePatterns.some((p) => f.path.includes(p));
        });

        const criticalCandidates = [
          'package.json',
          'prisma/schema.prisma',
          'src/db/schema.ts',
          'db/schema.ts',
          'src/app/page.tsx',
          'src/app/layout.tsx',
          'next.config.ts',
          'next.config.js',
          'next.config.mjs',
          'tailwind.config.ts',
          'tailwind.config.js',
          'postcss.config.js',
          'postcss.config.mjs',
          'README.md',
        ];

        const otherRepresentativeFiles = filteredFiles
          .filter((f) => {
            const pathLower = f.path.toLowerCase();
            const isCode =
              pathLower.endsWith('.tsx') ||
              pathLower.endsWith('.ts') ||
              pathLower.endsWith('.js') ||
              pathLower.endsWith('.jsx') ||
              pathLower.endsWith('.prisma') ||
              pathLower.endsWith('.py') ||
              pathLower.endsWith('.md');
            return isCode && !criticalCandidates.includes(f.path);
          })
          .slice(0, 10)
          .map((f) => f.path);

        const filesToRead = [
          ...criticalCandidates.filter((p) => filteredFiles.some((f) => f.path === p)),
          ...otherRepresentativeFiles,
        ].slice(0, 15);

        const fileContents: Record<string, string> = {};
        // Implement bounded concurrency using a promise-based worker pool pattern
        const MAX_CONCURRENT_FETCHES = 5;
        const queue: string[] = [...filesToRead];

        const worker = async (): Promise<void> => {
          while (queue.length > 0) {
            const p = queue.shift()!;
            try {
              const content = await fetchGithubFile(token, owner, repo, branch, p);
              if (content) {
                fileContents[p] = content;
              }
            } catch (e) {
              console.error(`[CHAT] Error fetching file ${p}:`, e);
            }
          }
        };

        const fileFetchPromises: Promise<void>[] = [];
        for (let i = 0; i < MAX_CONCURRENT_FETCHES; i++) {
          fileFetchPromises.push(worker());
        }
        await Promise.all(fileFetchPromises);

        fetchedFilesCount = Object.keys(fileContents).length;

        const fileTreeStr = filteredFiles
          .map((f) => `- ${f.path} (${(f.size / 1024).toFixed(1)} KB)`)
          .join('\n');

        let contentsSection = '';
        for (const [p, content] of Object.entries(fileContents)) {
          contentsSection += `\n--- FILE: ${p} ---\n${scrubSectionMarkers(content.slice(0, 4500))}\n`;
        }

        systemContext = `
===================================================
[DENSITY INJECTOR] ACTUAL REPOSITORY CODE AND WORKSPACE DESIGN
===================================================
Branch: "${branch}"
Repository Path: "${owner}/${repo}"

Workspace File Layout (${filteredFiles.length} files):
${fileTreeStr}

Real Repository Core File Contents:
${contentsSection}
===================================================
`;
      } else {
        const readmeContent = await fetchGithubFile(token, owner, repo, branch, 'README.md');
        if (readmeContent) {
          fetchedFilesCount = 1;
          systemContext = `
===================================================
[INSTRUCTION SAFETY] ACTIVE TARGET REPOSITORY README.md
===================================================
${scrubSectionMarkers(readmeContent.slice(0, 8000))}
===================================================
`;
        }
      }
    }

    const setupComplete = stateObj.setupComplete === true;
    const evolutionCycle = typeof stateObj.evolutionCycle === 'number' ? stateObj.evolutionCycle : 0;
    const contextInfo = `State: ${setupComplete ? 'OPERATIONAL' : 'SETUP'} | Cycle: ${evolutionCycle} | Repo: ${owner || 'unknown'}/${repo || 'unknown'} | Branch: ${branch || 'unknown'}`;
    const customDirective =
      typeof customSystemPrompt === 'string' && customSystemPrompt.trim()
        ? `\n\nOPERATOR CHAT DIRECTIVE:\n${scrubSectionMarkers(customSystemPrompt.trim().slice(0, 1500))}`
        : '';

    const enhancedSystemPrompt = `${DALEK_CAAN_SYSTEM_PROMPT}${customDirective}\n\n${hallucinationDirective}\n\n${contextInfo}${systemContext ? `\n\n${systemContext}` : ''}`;

    const mergedKeys = {
      ...stateKeys,
      ...(apiKeys && typeof apiKeys === 'object' ? (apiKeys as Record<string, unknown>) : {}),
    };
    const { geminiApiKey, geminiModel, nvidiaApiKey, nvidiaModel } = extractLlmKeys(mergedKeys);

    const safeHistory = Array.isArray(history)
      ? history.filter(
          (m): m is { role: string; content: string } =>
            Boolean(m && typeof m === 'object' && typeof (m as Record<string, unknown>).role === 'string' && typeof (m as Record<string, unknown>).content === 'string')
        )
      : [];

    const result = await callLlmChat(
      enhancedSystemPrompt,
      message,
      safeHistory,
      geminiApiKey,
      nvidiaApiKey,
      nvidiaModel,
      chatTemperature,
      chatTopP,
      geminiModel
    );

    const content =
      result.text ||
      dalekBrainChat(enhancedSystemPrompt, message, safeHistory) ||
      'Processing error. Try again.';

    return NextResponse.json({
      content,
      success: true,
      provider: result.provider || 'Dalek Brain',
      fallbackFrom: result.fallbackFrom,
      analyzedFilesCount: fetchedFilesCount,
      totalFilesInRepo: fetchedTreeCount,
    });
  } catch (error) {
    console.error('Chat API error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json(
      { content: '', success: false, error: errorMessage },
      { status: 500 }
    );
  }
}
