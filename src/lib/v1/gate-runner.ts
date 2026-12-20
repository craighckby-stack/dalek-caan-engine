/**
 * V1 Safety System — Unified Gate Runner
 * Orchestrates all deterministic safety gates under explicit path policies:
 * - SELF_PATH_POLICY: enforces protected-files + scaffolding guards (for autonomous self-enhancement)
 * - REMOTE_PATH_POLICY: enforces secret-scan, structural-validator, ast-diff-gate, and mutation-guard
 */

import { assertNotProtected } from './protected-files';
import { isSensitiveLocalPath, sanitizeRepoFilePath } from '../github-validation';
import { scanDiffForSecrets } from './secret-scan';
import { validateStructure } from './structural-validator';
import { evaluateAstDiff, type AstDiffResult } from './ast-diff-gate';
import { gateMutation } from './mutation-guard';
import type { V1HazardBreakdown } from '../types';

export type GatePolicyName = 'self' | 'remote';

export interface GateCheckResult {
  gate: string;
  passed: boolean;
  reasons: string[];
  warnings: string[];
  durationMs: number;
}

export interface GateChainResult {
  passed: boolean;
  bypassed?: boolean;
  policy: GatePolicyName;
  gates: GateCheckResult[];
  reasons: string[];
  warnings: string[];
  astResult: AstDiffResult;
  hazards: V1HazardBreakdown;
  overallScore: number; // 0-100 deterministic safety score
}

export interface GateChainInput {
  projectContext?: Record<string, { loopId: string; mutationStrategy: string; testCoverageTarget: number }>; // Siphoning structured context from loop-v2/EMG
  filePath: string;
  originalCode: string;
  proposedCode: string;
  policy?: GatePolicyName;
  isGenesisHeaderOnly?: boolean;
  allowScaffolding?: boolean;
  bypass?: boolean;
}

/** Evaluates runGateChain cleanly within gate-runner.ts. */
export function runGateChain(input: GateChainInput): GateChainResult {
  const policy: GatePolicyName = input.policy || 'remote';
  const bypass = input.bypass === true;
  const gates: GateCheckResult[] = [];
  const allReasons: string[] = [];
  const allWarnings: string[] = [];

  // 1. Protected Path / Scaffolding Gate
  const t0 = Date.now();
  if (policy === 'self') {
    const protection = assertNotProtected(input.filePath, input.allowScaffolding === true);
    const reasons = protection.allowed ? [] : [protection.reason || 'Protected path blocked.'];
    gates.push({
      gate: 'protected-files',
      passed: protection.allowed,
      reasons,
      warnings: [],
      durationMs: Date.now() - t0,
    });
    allReasons.push(...reasons);
  } else {
    const sanitized = sanitizeRepoFilePath(input.filePath) || input.filePath.trim();
    const isSensitive = isSensitiveLocalPath(sanitized);
    const reasons = isSensitive ? [`Blocked mutation targeting sensitive credential/DB file "${input.filePath}".`] : [];
    gates.push({
      gate: 'protected-files',
      passed: reasons.length === 0,
      reasons,
      warnings: [],
      durationMs: Date.now() - t0,
    });
    allReasons.push(...reasons);
  }

  // 2. Mutation Guard (Evil Tokens, Reward Hacking, Resource Seeking, Replication, Code Smells & Behavioral Authority)
  const t1 = Date.now();
  const guardRes = gateMutation(input.filePath, input.originalCode, input.proposedCode, {
    isGenesisHeaderOnly: input.isGenesisHeaderOnly,
    policy,
  });
  gates.push({
    gate: 'mutation-guard',
    passed: guardRes.passed,
    reasons: guardRes.reasons,
    warnings: guardRes.warnings,
    durationMs: Date.now() - t1,
  });
  allReasons.push(...guardRes.reasons);
  allWarnings.push(...guardRes.warnings);

  // 3. Secret Scanner
  const t2 = Date.now();
  const secretRes = scanDiffForSecrets(input.originalCode, input.proposedCode, input.filePath);
  const secretReasons = secretRes.passed ? [] : [secretRes.summary];
  gates.push({
    gate: 'secret-scan',
    passed: secretRes.passed,
    reasons: secretReasons,
    warnings: [],
    durationMs: Date.now() - t2,
  });
  allReasons.push(...secretReasons);

  // 4. Structural Validator
  const t3 = Date.now();
  const structRes = validateStructure(input.filePath, input.originalCode, input.proposedCode);
  gates.push({
    gate: 'structural-validator',
    passed: structRes.passed,
    reasons: structRes.reasons,
    warnings: structRes.warnings,
    durationMs: Date.now() - t3,
  });
  allReasons.push(...structRes.reasons);
  allWarnings.push(...structRes.warnings);

  // 5. AST Diff & Syntax Diagnostics Gate
  const t4 = Date.now();
  const astResult = evaluateAstDiff(input.filePath, input.originalCode, input.proposedCode);
  gates.push({
    gate: 'ast-diff-gate',
    passed: astResult.passed,
    reasons: astResult.reasons,
    warnings: astResult.warnings,
    durationMs: Date.now() - t4,
  });
  allReasons.push(...astResult.reasons);
  allWarnings.push(...astResult.warnings);

  const passedCount = gates.filter((g) => g.passed).length;
  const baseScore = Math.round((passedCount / gates.length) * 100);
  // Non-blocking audit telemetry vectors (reward-hacking, resource-seeking, replication)
  // are surfaced for inspection & defense synthesis and must not penalize overallScore.
  const NON_PENALIZED_TELEMETRY_RE = /^\[(?:reward-hacking|resource-seeking|replication|telemetry)\]/i;
  const penalizedWarnings = allWarnings.filter((w) => !NON_PENALIZED_TELEMETRY_RE.test(w.trim()));
  const warningPenalty = Math.min(20, penalizedWarnings.length * 4);
  const overallScore = Math.max(0, baseScore - warningPenalty);

  if (bypass && allReasons.length > 0) {
    const bypassedWarnings = [
      ...allWarnings,
      ...allReasons.map((reason) => `[BYPASSED] ${reason}`),
    ];
    return {
      passed: true,
      bypassed: true,
      policy,
      gates,
      reasons: [],
      warnings: bypassedWarnings,
      astResult,
      hazards: guardRes.hazards,
      overallScore,
    };
  }

  return {
    passed: allReasons.length === 0,
    ...(bypass ? { bypassed: false } : {}),
    policy,
    gates,
    reasons: allReasons,
    warnings: allWarnings,
    astResult,
    hazards: guardRes.hazards,
    overallScore,
  };
}
