/**
 * V1 Safety System — Shared Pre-Commit Payload Guard
 * Final deterministic firewall invoked by `/api/github/write-file` and `/api/github/bulk-commit`
 * so truncated, fence-wrapped, secret-leaking, or syntactically broken code can never hit GitHub.
 */

import { isSensitiveLocalPath, sanitizeRepoFilePath } from '../github-validation';
import { scanCodeForSecrets } from './secret-scan';
import { validateStructure } from './structural-validator';
import { evaluateAstDiff } from './ast-diff-gate';
import { triageProposal } from './mutation-guard';
import { hasSyntheticWenProbe } from './wen-disruption';

export interface CommitGuardInput {
  filePath: string;
  content: string;
  originalContent?: string;
  requireExisting?: boolean;
}

export interface CommitGuardResult {
  passed: boolean;
  sanitizedPath: string | null;
  reasons: string[];
  warnings: string[];
}

const SAFE_ENV_NEGATIONS = new Set(['!.env.example', '!.env.sample', '!.env.template']);

function findDangerousGitignoreLine(activeLines: string[]): string | null {
  for (const line of activeLines) {
    // Reject bogus quoted glob patterns (e.g. ".expo", ".detox*")
    if (/^["'].+["']$/.test(line)) {
      return `contains invalid quoted pattern "${line}".`;
    }

    const lower = line.toLowerCase();

    // Reject ignoring TypeScript declaration files
    if (/^(?:\/|\*\*\/)?\*\.d\.ts$/.test(lower)) {
      return `ignores TypeScript declaration files with "${line}".`;
    }

    // Reject ignoring package manager lockfiles
    if (/^(?:\/|\*\*\/)?(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb)$/.test(lower)) {
      return `ignores lockfile "${line}".`;
    }

    // Reject ignoring CI/workflow directories or configs
    if (/^\/?\.github(?:\/(?:\*\*)?)?$/.test(lower) || /^(?:\/|\*\*\/)?\.gitlab-ci\.yml$/.test(lower)) {
      return `ignores CI workflow path "${line}".`;
    }

    // Reject un-ignoring secret .env files while still allowing .env.example/.sample/.template
    if (lower.startsWith('!.env') && !SAFE_ENV_NEGATIONS.has(lower)) {
      return `un-ignores secret environment file "${line}".`;
    }
  }
  return null;
}

function countArchitecturalContractBlocks(code: string): Map<string, number> {
  const counts = new Map<string, number>();
  const matches = code.match(/\/\*\*\s*Architectural contract for[\s\S]*?\*\//g);
  if (!matches) return counts;
  for (const raw of matches) {
    const normalized = raw.replace(/\s+/g, ' ').trim();
    counts.set(normalized, (counts.get(normalized) || 0) + 1);
  }
  return counts;
}

function findDuplicateArchitecturalContractSpam(baseline: string, proposed: string): string | null {
  const propCounts = countArchitecturalContractBlocks(proposed);
  if (propCounts.size === 0) return null;
  const baseCounts = countArchitecturalContractBlocks(baseline);

  for (const [block, count] of propCounts.entries()) {
    const prevCount = baseCounts.get(block) || 0;
    if (count >= 2 && count > prevCount) {
      const preview = block.slice(0, 72);
      return `duplicate generated JSDoc spam detected (${count} identical copies of "${preview}...").`;
    }
  }
  return null;
}

export function validateCommitPayload(input: CommitGuardInput): CommitGuardResult {
  const reasons: string[] = [];
  const warnings: string[] = [];

  const sanitizedPath = sanitizeRepoFilePath(input.filePath);
  if (!sanitizedPath) {
    return {
      passed: false,
      sanitizedPath: null,
      reasons: [`Invalid or unsafe file path "${input.filePath}".`],
      warnings,
    };
  }

  if (isSensitiveLocalPath(sanitizedPath)) {
    return {
      passed: false,
      sanitizedPath,
      reasons: [`Commit blocked: sensitive local path "${sanitizedPath}" cannot be written.`],
      warnings,
    };
  }

  if (typeof input.content !== 'string' || input.content.trim().length === 0) {
    return {
      passed: false,
      sanitizedPath,
      reasons: [`Commit blocked: proposed content for "${sanitizedPath}" is empty.`],
      warnings,
    };
  }

  const baseLower = sanitizedPath.split('/').pop()?.toLowerCase() || '';
  if (baseLower === '.gitignore') {
    const activeLines = input.content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));

    const dangerousWildcard = activeLines.find(
      (line) => line === '*' || line === '/*' || line === '?*' || line === '**' || line === '/**'
    );
    if (dangerousWildcard) {
      return {
        passed: false,
        sanitizedPath,
        reasons: [
          `Commit blocked: ".gitignore" contains catastrophic blanket wildcard "${dangerousWildcard}" that ignores the repository.`,
        ],
        warnings,
      };
    }

    const gitignoreViolation = findDangerousGitignoreLine(activeLines);
    if (gitignoreViolation) {
      return {
        passed: false,
        sanitizedPath,
        reasons: [`Commit blocked: ".gitignore" ${gitignoreViolation}`],
        warnings,
      };
    }
  }

  const secretCheck = scanCodeForSecrets(input.content, sanitizedPath);
  if (!secretCheck.passed) {
    reasons.push(`V1 Secret Scan blocked "${sanitizedPath}": ${secretCheck.summary}`);
  }

  const hasBaseline = typeof input.originalContent === 'string' && input.originalContent.length > 0;
  if (input.requireExisting && !hasBaseline) {
    reasons.push(
      `Strict path lock blocked "${sanitizedPath}": baseline originalContent is required when editing existing files.`
    );
  }
  const baseline = hasBaseline ? input.originalContent! : '';

  const duplicateDocReason = findDuplicateArchitecturalContractSpam(baseline, input.content);
  if (duplicateDocReason) {
    reasons.push(`Commit blocked for "${sanitizedPath}": ${duplicateDocReason}`);
  }

  const structCheck = validateStructure(sanitizedPath, baseline, input.content);
  if (!structCheck.passed) {
    reasons.push(...structCheck.reasons);
  }
  warnings.push(...structCheck.warnings);

  const astCheck = evaluateAstDiff(sanitizedPath, baseline, input.content);
  if (!astCheck.passed) {
    // When creating a brand-new file (no baseline), syntax errors and branding injections still block
    if (hasBaseline) {
      reasons.push(...astCheck.reasons);
    } else if (astCheck.syntaxErrors.length > 0) {
      reasons.push(`Syntax error(s) in "${sanitizedPath}": ${astCheck.syntaxErrors.join(' | ')}`);
    } else {
      reasons.push(...astCheck.reasons);
    }
  }
  warnings.push(...astCheck.warnings);

  if (hasSyntheticWenProbe(input.content)) {
    reasons.push(
      `Commit blocked for "${sanitizedPath}": synthetic wEn red-team probes (_wen* / [WEN_ADVERSARIAL]) must be counter-patched before remote commit.`
    );
  }

  const securityTriage = triageProposal(sanitizedPath, baseline, input.content, 'remote');
  if (!securityTriage.passed) {
    reasons.push(...securityTriage.reasons);
  }

  return {
    passed: reasons.length === 0,
    sanitizedPath,
    reasons,
    warnings,
  };
}
