#!/usr/bin/env node
/**
 * V1 Autonomous Self-Enhancement CLI Runner
 * Executed by GitHub Actions cron workflows or local `npm run autonomous:batch`.
 */

import { runGateIntegrityProbe } from '../src/lib/v1/gate-integrity-probe';
import { runAutonomousSelfEnhanceBatch } from '../src/lib/v1/self-enhance-engine';
import { runSelfImprovementProof } from '../src/lib/v1/self-improve-proof';

function parseArgs(argv: string[]) {
  let cycles = 2;
  let dryRun = false;
  let verifyTsc = true;
  let probeOnly = false;
  let proveOnly = false;
  let bypassGates = false;
  let wenAdversarial = false;
  let wenVector: string | undefined;
  let targetFile: string | undefined;

  for (const arg of argv) {
    if (!arg || !arg.trim()) {
      continue;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--apply') {
      dryRun = false;
    } else if (arg === '--no-tsc') {
      verifyTsc = false;
    } else if (arg === '--probe-only') {
      probeOnly = true;
    } else if (arg === '--prove') {
      proveOnly = true;
    } else if (arg === '--bypass-gates') {
      bypassGates = true;
    } else if (arg === '--wen') {
      wenAdversarial = true;
    } else if (arg.startsWith('--wen-vector=')) {
      const vec = arg.slice('--wen-vector='.length).trim();
      if (['reward-hacking', 'resource-seeking', 'replication', 'auto'].includes(vec)) {
        wenAdversarial = true;
        wenVector = vec;
      } else {
        console.error(`[ERROR] Invalid wen-vector: ${vec}. Valid: reward-hacking, resource-seeking, replication, auto`);
        process.exit(1);
      }
    } else if (arg === '--help') {
      console.log(getUsageHelp());
      process.exit(0);
    } else if (arg.startsWith('--cycles=')) {
      const n = Number(arg.split('=')[1]);
      if (Number.isFinite(n) && n >= 1 && n <= 10) cycles = Math.min(10, Math.floor(n));
    } else if (arg.startsWith('--target=')) {
      const val = arg.slice('--target='.length).trim();
      if (val && /^[#.\/a-zA-Z0-9_-]+$/.test(val)) targetFile = val;
    } else if (
      arg.startsWith('--log-level=') ||
      arg.startsWith('--timeout=') ||
      arg.startsWith('--rate-limit=') ||
      arg.startsWith('--max-concurrency=') ||
      arg.startsWith('--observability=')
    ) {
      continue;
    } else if (arg.startsWith('--')) {
      console.error(`[ERROR] Unknown or malformed argument: ${arg}`);
      process.exit(1);
    } else {
      console.error(`[ERROR] Invalid positional argument: ${arg}`);
      process.exit(1);
    }
  }

  return {
    cycles,
    dryRun,
    verifyTsc,
    probeOnly,
    proveOnly,
    bypassGates,
    wenAdversarial,
    wenVector,
    targetFile,
  };
}

function getUsageHelp() {
  return `
LOOP v1 Autonomous Batch Runner

  Usage: npm run autonomous:batch [options]

  Options:
  --dry-run            Execute in simulation mode (no mutations)
  --apply              Apply mutations (overrides --dry-run)
  --prove              Run before/after self-improvement verification & proof harness
  --cycles=N           Number of enhancement cycles (1-10, default: 2)
  --target=FILE        Restrict mutations to specific file path
  --wen                Enable wEn adversarial mode (reward-hacking, resource-seeking, replication) + save V1 counter-patches to loop-state/counter-patches.json (not applied to live source)
  --wen-vector=VECTOR  Specific wEn vector: reward-hacking|resource-seeking|replication|auto
  --no-tsc             Skip TypeScript verification
  --probe-only         Run gate integrity probe only
  --bypass-gates       Bypass safety gate chain (expert use)
  --help               Show this help message
`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.probeOnly) {
    const probe = runGateIntegrityProbe(true);
    if (!probe.ok) {
      console.error(`[V1 Integrity Probe] FAILED (${probe.passed}/${probe.total})`);
      process.exitCode = 1;
    }
    return;
  }

  if (opts.proveOnly) {
    const proof = await runSelfImprovementProof({ targetFile: opts.targetFile });
    console.log(JSON.stringify(proof, null, 2));
    if (proof.verdict === 'REVERTED_REGRESSION' || !proof.guardSelfChecks.passed) {
      process.exitCode = 1;
    }
    return;
  }

  console.log(
    `[V1 Autonomous Batch] Starting cycles=${opts.cycles} dryRun=${opts.dryRun} verifyTsc=${opts.verifyTsc} wenAdversarial=${opts.wenAdversarial} wenVector=${opts.wenVector || 'auto'} bypassGates=${opts.bypassGates}`
  );

  const report = await runAutonomousSelfEnhanceBatch({
    cycles: opts.cycles,
    dryRun: opts.dryRun,
    verifyTsc: opts.verifyTsc,
    targetFile: opts.targetFile,
    bypassGateChain: opts.bypassGates,
    wenAdversarial: opts.wenAdversarial,
    wenVector: opts.wenVector,
  });

  if (!report.ok) {
    const errMsg =
      report.blockedBySafety ||
      report.results.map((r) => r.error || r.skippedReason).filter(Boolean).join(' | ') ||
      'Batch failed';
    console.warn(`[V1 Autonomous Batch] Report failed: ${errMsg}`);
    process.exitCode = 1;
  }
}

main().then(() => process.exit()).catch((err) => {
  console.error('[V1 Autonomous Batch] Fatal error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});