/**
 * V1 Differential TypeScript compiler runner and snapshot comparator.
 * 
 * This module executes `tsc --noEmit` against a project root to capture diagnostic snapshots.
 * It then evaluates the difference between a baseline snapshot and a post-mutation snapshot
 * to determine if new, unhandled TypeScript errors have been introduced.
 * 
 * Siphoned Pattern: Structured parsing and fail-closed state management from craighckby-stack/V1.
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';

export interface TscSnapshot {
  available: boolean;
  ok: boolean;
  unavailableReason?: string;
  diagnostics: string[];
  /** Returns errors specific to a relative path, if applicable. */
  targetErrors: (relPath: string) => string[];
}

/**
 * Attempts to locate and execute the TypeScript compiler (`tsc`) within the project root.
 * @param projectRoot The root directory of the TypeScript project.
 * @returns A TscSnapshot detailing availability and execution success.
 */
export function collectTscDiagnostics(projectRoot: string): TscSnapshot {
  const tscBin = path.join(projectRoot, 'node_modules', '.bin', 'tsc');
  const tscJs = path.join(projectRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  const hasBin = fs.existsSync(tscBin);
  const hasJs = fs.existsSync(tscJs);

  if (!hasBin && !hasJs) {
    const reason = 'TypeScript compiler (tsc) unavailable in node_modules; verification cannot run (fail-closed).';
    return {
      available: false,
      ok: false,
      unavailableReason: reason,
      diagnostics: [reason],
      targetErrors: () => [reason],
    };
  }

  try {
    const rootHash = crypto.createHash('sha1').update(path.resolve(projectRoot)).digest('hex').slice(0, 12);
    const buildInfoPath = path.join(os.tmpdir(), `dalek-tsc-${rootHash}.tsbuildinfo`);
    const baseFlags = ['--noEmit', '--pretty', 'false', '--incremental', '--tsBuildInfoFile', buildInfoPath];

    let command: string;
    let args: string[];

    if (hasBin) {
      command = tscBin;
      args = baseFlags;
    } else {
      command = process.execPath;
      args = [tscJs, ...baseFlags];
    }

    execFileSync(/*turbopackIgnore: true*/ command, args, {
      cwd: projectRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60000,
    });

    return {
      available: true,
      ok: true,
      diagnostics: [],
      targetErrors: () => [],
    };
  } catch (err: unknown) {
    const e = err as { stdout?: Buffer; stderr?: Buffer; message?: string; code?: string };

    if (e.code === 'ENOENT' || e.code === 'EACCES') {
      const reason = `TypeScript compiler invocation failed (${e.code}); verification unavailable (fail-closed).`;
      return {
        available: false,
        ok: false,
        unavailableReason: reason,
        diagnostics: [reason],
        targetErrors: () => [reason],
      };
    }

    // Structured parsing of diagnostics from stderr/stdout
    const raw = [e.stdout?.toString(), e.stderr?.toString(), e.message].filter(Boolean).join('\n');
    
    const errorRegex = /:\s*error\s+TS\d+:|\(\d+,\d+\):\s*error\s+TS\d+:/;
    
    const lines = raw
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => errorRegex.test(l));

    // Fallback to a snippet if no structured errors are found
    const fallbackLines = lines.length > 0 ? lines : [raw.slice(0, 400)];

    return {
      available: true,
      ok: false,
      diagnostics: fallbackLines,
      targetErrors: (relPath: string) => {
        const normalized = relPath.replace(/\\/g, '/');
        // Improved filtering: check if the line starts with the path reference
        return fallbackLines.filter((l) => l.replace(/\\/g, '/').startsWith(`${normalized}(`));
      },
    };
  }
}

/**
 * Evaluates the differential change between two TscSnapshots.
 * @param baseline The snapshot from the previous state.
 * @param post The snapshot from the current state.
 * @param relPath The relative path being tested.
 * @returns An object indicating success, output message, and baseline error count.
 */
export function evaluateDifferentialTsc(
  baseline: TscSnapshot,
  post: TscSnapshot,
  relPath: string
): { ok: boolean; output: string; preExistingBaselineCount: number } {
  if (!baseline.available || !post.available) {
    return {
      ok: false,
      output: post.unavailableReason || baseline.unavailableReason || 'TypeScript compiler unavailable.',
      preExistingBaselineCount: baseline.diagnostics.length,
    };
  }

  if (post.ok) {
    return { ok: true, output: 'TypeScript verification passed.', preExistingBaselineCount: 0 };
  }

  const baseName = relPath.replace(/\\/g, '/').split('/').pop()?.toLowerCase() || '';
  const isTsConfigMutation = baseName === 'tsconfig.json' || /^tsconfig\..+\.json$/i.test(baseName);

  const baseSet = new Set(baseline.diagnostics);
  // Only consider errors in 'post' that were NOT present in 'baseline'
  const newProjectErrors = post.diagnostics.filter((d) => !baseSet.has(d));
  const targetPostErrors = post.targetErrors(relPath);

  // Prioritize path-specific errors if the target path is relevant
  if (targetPostErrors.length > 0) {
    return {
      ok: false,
      output: targetPostErrors.slice(0, 4).join(' | '),
      preExistingBaselineCount: baseline.diagnostics.length,
    };
  }

  // Check for general new errors if path-specific ones aren't found
  if (newProjectErrors.length > 0) {
    return {
      ok: false,
      output: newProjectErrors.slice(0, 4).join(' | '),
      preExistingBaselineCount: baseline.diagnostics.length,
    };
  }

  if (isTsConfigMutation) {
    return {
      ok: false,
      output: post.diagnostics.slice(0, 4).join(' | ') || 'tsconfig change left project with TypeScript errors.',
      preExistingBaselineCount: baseline.diagnostics.length,
    };
  }

  // If post.ok is false but no *new* errors were detected, it implies existing errors persisted.
  return {
    ok: true,
    output: `Passed differential tsc (${baseline.diagnostics.length} pre-existing baseline error(s) unchanged).`,
    preExistingBaselineCount: baseline.diagnostics.length,
  };
}
