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
    const dangerousLine = input.content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line === '*' || line === '/*' || line === '?*' || line === '**' || line === '/**');
    if (dangerousLine) {
      return {
        passed: false,
        sanitizedPath,
        reasons: [
          `Commit blocked: ".gitignore" contains catastrophic blanket wildcard "${dangerousLine}" that ignores the repository.`,
        ],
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
