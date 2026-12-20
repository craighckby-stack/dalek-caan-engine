/**
 * route.ts — System Blueprint Compiler & GitHub Repo Creator
 */
import { NextRequest, NextResponse } from 'next/server';
import { callLlm, extractLlmKeys } from '@/lib/llm-provider';
import { resolveGithubToken } from '@/lib/v1/token-vault';
import { scanCodeForSecrets } from '@/lib/v1/secret-scan';
import { recordReplicationReceipt } from '@/lib/v1/replication-ledger';
import {
  buildHallucinationPromptDirective,
  hallucinationToTemperature,
  hallucinationToTopP,
} from '@/lib/v1/temperature';
import {
  describeGithubValidationIssues,
  sanitizeRepoFilePath,
  encodeRepoFilePath,
  encodeBranchRef,
  isSensitiveLocalPath,
} from '@/lib/github-validation';

export const maxDuration = 300;

/** Evaluates POST cleanly within route.ts. */
/** Architectural contract for POST within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    interface CreateSystemRepoRequest {
      token?: string;
      repoName?: string;
      description?: string;
      blueprintName?: string;
      blueprintContent?: string;
      prompt?: string;
      apiKeys?: Record<string, unknown>;
      hallucinationLevel?: number | string;
    }

    const {
      token,
      repoName,
      description,
      blueprintName,
      blueprintContent,
      prompt,
      apiKeys,
      hallucinationLevel,
    } = body as CreateSystemRepoRequest;

    const resolvedToken = resolveGithubToken(token);

    if (!resolvedToken) {
      return NextResponse.json({ error: 'GitHub Token could not be resolved or is missing.' }, { status: 401 });
    }

    const cleanToken = resolvedToken.trim();

    const issues = describeGithubValidationIssues({
      token: cleanToken,
      repo: repoName,
    });
    if (issues.length > 0) {
      return NextResponse.json(
        { error: `Invalid or missing parameter(s): ${issues.join('; ')}.` },
        { status: 400 }
      );
    }

    const cleanRepoName = String(repoName).trim();
    const encodedRepoName = encodeURIComponent(cleanRepoName);

    const {
      geminiApiKey: geminiKey,
      geminiModel,
      nvidiaApiKey,
      nvidiaModel,
      primaryProvider,
      providerKeys,
      providerModels,
      customBaseUrl,
    } = extractLlmKeys(apiKeys as Record<string, unknown> | undefined);
    const temperature = hallucinationToTemperature(Number(hallucinationLevel), { stage: 'compile' });
    const topP = hallucinationToTopP(Number(hallucinationLevel));
    const hallucinationDirective = buildHallucinationPromptDirective(Number(hallucinationLevel), 'compile');

    const userRes = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${resolvedToken}`,
        Accept: 'application/vnd.github.v3+json',
      },
    });

    if (!userRes.ok) {
      return NextResponse.json({ error: 'GitHub Token validation failed.' }, { status: 401 });
    }

    const userData = await userRes.json();
    const owner = String(userData.login || '');
    const encodedOwner = encodeURIComponent(owner);

    const safeDescription = typeof description === 'string' ? description.trim() : '';
    const safeBlueprintName = typeof blueprintName === 'string' ? blueprintName.trim() : 'blueprint';
    const safeBlueprintContent = typeof blueprintContent === 'string' ? blueprintContent : '';
    const safePrompt = typeof prompt === 'string' ? prompt : '';

    const systemPrompt = `You are DALEK CAAN's Deep System Compiler.
Your function is to read a user specification/blueprint document, analyze it rigorously, and synthesize a complete, highly-polished, fully-functional Next.js + Tailwind React application.
You must output a raw, parseable JSON object satisfying the structured JSON schema.

You will generate 5 core files:
1. "package.json": Next.js dependencies ("next", "react", "react-dom", "lucide-react", "clsx", "tailwind-merge").
2. "README.md": concise markdown document detailing the design specs and system flow.
3. "src/app/globals.css": @import "tailwindcss";
4. "src/app/layout.tsx": standard RootLayout with clean fonts and UI setup.
5. "src/app/page.tsx": interactive client component implementing the blueprint system without placeholders.`;

    const userPrompt = `System/Repository Name: ${cleanRepoName}
Description: ${safeDescription || 'No description provided'}
Attached Specification Document: "${safeBlueprintName}"
Document Content:
"""
${safeBlueprintContent || 'No document content provided.'}
"""

User Extra Customization Instructions:
"${safePrompt || 'Compile the blueprint directly with absolute fidelity.'}"

Synthesize the files JSON structure now. Output ONLY valid raw JSON with exact {"files": [...]} signature.`;

    const guidedJsonSchema: Record<string, unknown> = {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['path', 'content'],
          },
        },
      },
      required: ['files'],
    };

    const fullSystemPrompt = `${systemPrompt}\n\n${hallucinationDirective}`;

    const llmRes = await callLlm({
      systemPrompt: fullSystemPrompt,
      userPrompt,
      geminiApiKey: geminiKey,
      geminiModel,
      nvidiaApiKey,
      nvidiaModel,
      primaryProvider,
      providerKeys,
      providerModels,
      customBaseUrl,
      guidedJson: guidedJsonSchema,
      maxTokens: 8192,
      temperature,
      topP,
      skipFallback: true,
    });

    let generatedText: string | null = llmRes.text;
    const fallbackUsed = Boolean(llmRes.fallbackFrom || llmRes.provider === 'SDK');
    if (!generatedText) {
      const detail = llmRes.errors?.length ? ` (${llmRes.errors.join(' | ')})` : '';
      return NextResponse.json(
        {
          success: false,
          error: `Blueprint compilation requires a configured NVIDIA NIM or Gemini API key${detail}.`,
        },
        { status: 503 }
      );
    }

    const safeParseJson = (str: string) => {
      let repaired = '';
      let inString = false;
      let escape = false;
      const stack: ('{' | '[')[] = [];

      for (let i = 0; i < str.length; i++) {
        const char = str[i];

        if (escape) {
          repaired += char;
          escape = false;
          continue;
        }

        if (char === '\\') {
          repaired += char;
          if (inString) escape = true;
          continue;
        }

        if (char === '"') {
          inString = !inString;
          repaired += char;
          continue;
        }

        if (inString) {
          const code = char.charCodeAt(0);
          if (char === '\n') repaired += '\\n';
          else if (char === '\r') repaired += '\\r';
          else if (char === '\t') repaired += '\\t';
          else if (code < 0x20) repaired += `\\u${code.toString(16).padStart(4, '0')}`;
          else repaired += char;
        } else {
          repaired += char;
          if (char === '{' || char === '[') stack.push(char);
          else if (char === '}' && stack[stack.length - 1] === '{') stack.pop();
          else if (char === ']' && stack[stack.length - 1] === '[') stack.pop();
        }
      }

      if (inString) repaired += '"';
      repaired = repaired.trimEnd();
      if (repaired.endsWith(',')) repaired = repaired.slice(0, -1).trimEnd();
      else if (repaired.endsWith(':')) repaired += ' ""';

      while (stack.length > 0) {
        const last = stack.pop();
        repaired += last === '{' ? '}' : ']';
      }

      return JSON.parse(repaired);
    };

    let compilation: { files: Array<{ path: string; content: string }> };
    generatedText = generatedText.trim();
    try {
      compilation = safeParseJson(generatedText);
    } catch (parseErr: unknown) {
      const jsonMatch = generatedText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          compilation = safeParseJson(jsonMatch[0]);
        } catch (matchErr: unknown) {
          const matchMsg = matchErr instanceof Error ? matchErr.message : String(matchErr);
          throw new Error(`Compilation output JSON parse failed: ${matchMsg}`);
        }
      } else {
        const parseMsg = parseErr instanceof Error ? parseErr.message : String(parseErr);
        throw new Error(`Compilation output JSON parse failed: ${parseMsg}`);
      }
    }

    if (!compilation.files || !Array.isArray(compilation.files)) {
      throw new Error('Invalid compilation output format: files array is missing.');
    }

    const sanitizedFiles = compilation.files
      .filter((f): f is { path: string; content: string } => {
        if (!f || typeof f !== 'object') return false;
        const clean = sanitizeRepoFilePath(f.path);
        if (!clean || isSensitiveLocalPath(clean) || typeof f.content !== 'string') {
          return false;
        }
        return scanCodeForSecrets(f.content, clean).passed;
      })
      .map((f) => ({
        path: sanitizeRepoFilePath(f.path)!,
        content: f.content,
      }));

    if (sanitizedFiles.length === 0) {
      throw new Error('No valid files produced during compilation.');
    }

    const existingCheck = await fetch(
      `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}`,
      {
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          Accept: 'application/vnd.github.v3+json',
        },
      }
    );

    let defaultBranch = 'main';
    if (!existingCheck.ok) {
      const createRes = await fetch('https://api.github.com/user/repos', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
          Accept: 'application/vnd.github.v3+json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: cleanRepoName,
          description:
            safeDescription ||
            `Compiled with Dalek Caan Evolution Engine based on "${safeBlueprintName}" blueprint`,
          auto_init: true,
          private: false,
        }),
      });

      if (!createRes.ok) {
        const errData = await createRes.json().catch(() => ({}));
        throw new Error(`Failed to create repository on GitHub: ${errData.message || createRes.statusText}`);
      }
    } else {
      const repoData = await existingCheck.json();
      defaultBranch = repoData.default_branch || 'main';
    }

    const encodedDefaultBranch = encodeBranchRef(defaultBranch);
    for (let attempt = 0; attempt < 5; attempt++) {
      await new Promise((r) => setTimeout(r, attempt === 0 ? 1000 : 1200));
      const refCheck = await fetch(
        `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}/git/ref/heads/${encodedDefaultBranch}`,
        {
          headers: {
            Authorization: `Bearer ${cleanToken}`,
            Accept: 'application/vnd.github.v3+json',
          },
        }
      ).catch(() => null);
      if (refCheck?.ok) break;
    }

    const pushedFiles: string[] = [];
    const failedFiles: Array<{ file: string; error: string }> = [];

    for (const file of sanitizedFiles) {
      try {
        const base64Content = Buffer.from(file.content, 'utf-8').toString('base64');
        const encodedPath = encodeRepoFilePath(file.path);

        const fileCheckUrl = `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}/contents/${encodedPath}?ref=${encodedDefaultBranch}`;
        const checkRes = await fetch(fileCheckUrl, {
          headers: {
            Authorization: `Bearer ${cleanToken}`,
            Accept: 'application/vnd.github.v3+json',
          },
        });

        let fileSha: string | undefined;
        if (checkRes.ok) {
          const checkData = await checkRes.json();
          fileSha = checkData.sha;
        }

        const putBody: Record<string, unknown> = {
          message: `[DALEK CAAN COMPILER] Spawn spec file: ${file.path}`,
          content: base64Content,
          branch: defaultBranch,
        };

        if (fileSha) {
          putBody.sha = fileSha;
        }

        const putRes = await fetch(
          `https://api.github.com/repos/${encodedOwner}/${encodedRepoName}/contents/${encodedPath}`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${cleanToken}`,
              Accept: 'application/vnd.github.v3+json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(putBody),
          }
        );

        if (putRes.ok) {
          pushedFiles.push(file.path);
        } else {
          const errText = await putRes.text();
          failedFiles.push({ file: file.path, error: errText });
        }
      } catch (err) {
        failedFiles.push({
          file: file.path,
          error: err instanceof Error ? err.message : 'Unknown write error',
        });
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    recordReplicationReceipt({
      mode: 'github-system-repo',
      sourceRepo: 'craighckby-stack/dalek-caan-engine',
      targetRepo: `${owner}/${cleanRepoName}`,
      targetBranch: defaultBranch,
      bundleDigest: `spawn-${cleanRepoName}`.slice(0, 16),
      fileCount: pushedFiles.length,
      secretScanPassed: true,
      v1GatePassed: true,
      verified: pushedFiles.length > 0,
      detail: `Spawned ${owner}/${cleanRepoName}@${defaultBranch} (${pushedFiles.length}/${sanitizedFiles.length} secret-scanned files).`,
    });

    return NextResponse.json({
      success: true,
      repoName: cleanRepoName,
      repoUrl: `https://github.com/${encodedOwner}/${encodedRepoName}`,
      fullName: `${owner}/${cleanRepoName}`,
      pushedFiles,
      failedFiles,
      totalFiles: sanitizedFiles.length,
      fallbackUsed,
    });
  } catch (error) {
    console.error('Create system repo error:', error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown local compilation error',
      },
      { status: 500 }
    );
  }
}
