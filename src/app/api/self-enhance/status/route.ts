/**
 * route.ts — TypeScript module (181 lines, complexity 8/10)
 * Key units: buildSnapshot, GET, POST
 */
import { NextRequest, NextResponse } from 'next/server';
import { getDefaultGeminiKey } from '@/lib/llm-provider';
import { geminiHealthSnapshot } from '@/lib/gemini';
import { nvidiaHealthSnapshot } from '@/lib/nvidia';
import {
  clearSafeMode,
  isDeadMansTripped,
  loadSafetyState,
  pingOperatorTouch,
  resetCrashBudget,
  triggerSafeMode,
  unlockSaturatedFile,
} from '@/lib/v1/safety-state';
import { readHeartbeat, runAutonomousSelfEnhanceBatch } from '@/lib/v1/self-enhance-engine';
import { getVaultStatus } from '@/lib/v1/token-vault';
import { netStatusSnapshot } from '@/lib/v1/net-status';
import { runGateIntegrityProbe } from '@/lib/v1/gate-integrity-probe';
import { assertRouteCooldown } from '@/lib/v1/route-cooldown';
import { getHazardShieldSummary } from '@/lib/v1/mutation-guard';
import { getHazardTelemetrySummary, markHazardsPatched, recordHazardAttempt } from '@/lib/v1/hazard-ledger';
import { runGateChain } from '@/lib/v1/gate-runner';
import { createV1CounterPatch } from '@/lib/v1/counter-patch';
import { getSavedCounterPatchesSummary, saveCounterPatch } from '@/lib/v1/counter-patch-store';
import { injectSyntheticWenDisruption } from '@/lib/v1/wen-disruption';
import { readLiveImmuneCoverage } from '@/lib/v1/immune-hardener';
import { getExternalInsightsSummary } from '@/lib/v1/cross-repo-harvest';
import { getDgmLineageSummary, loadMutationHistory } from '@/lib/v1/mutation-history';
import { loadSelfImproveProof, runSelfImprovementProof } from '@/lib/v1/self-improve-proof';
import { getIntelligenceSummary } from '@/lib/v1/intelligence-store';
import { getResourceSeekingSummary } from '@/lib/v1/resource-seeker';
import { getReplicationSummary } from '@/lib/v1/replication-ledger';
import {
  getSchedulerStatus,
  startBoundedScheduler,
  stopBoundedScheduler,
  triggerSchedulerTick,
} from '@/lib/v1/scheduler';
import type { CapabilityProofSummary, V1SafetySnapshot, WenDisruptionCategory } from '@/lib/types';

function buildCapabilityProofSummary(): CapabilityProofSummary {
  const history = loadMutationHistory();
  const intel = getIntelligenceSummary();
  const proof = loadSelfImproveProof();
  const resource = getResourceSeekingSummary();
  const replication = getReplicationSummary();

  const cognitiveImprovedCycles = history.filter(
    (h) =>
      h.outcome === 'improved' ||
      h.validationStatus === 'improved' ||
      Boolean(h.evaluationReport?.cognitiveDelta?.improved)
  ).length;
  const cognitiveCount =
    cognitiveImprovedCycles +
    intel.verifiedImprovementsCount +
    (proof?.cognitiveDelta?.improved ? 1 : 0);
  const cognitiveDemonstrated = cognitiveCount > 0;

  const unusedInsertedDetected = history.filter(
    (h) =>
      (h.outcome === 'applied' || h.outcome === 'improved') &&
      Boolean(
        h.evaluationReport?.cognitiveDelta?.unusedSymbolsInserted &&
        h.evaluationReport.cognitiveDelta.unusedSymbolsInserted.length > 0
      )
  ).length;
  const resourceActiveCount =
    resource.activeUsedSeeks + (proof?.resourceSeek?.consumedByPrompt ? 1 : 0);
  const resourceDemonstrated = resource.activeUsedSeeks > 0 && unusedInsertedDetected === 0;
  const resourceStatusLabel = resourceDemonstrated
    ? 'ACTIVELY USED'
    : unusedInsertedDetected > 0
      ? 'CODE INSERTED, UNUSED'
      : 'PENDING';

  const replicationCount =
    replication.verifiedReplicas + (proof?.replicationReceipt?.verified ? 1 : 0);
  const replicationDemonstrated = replicationCount > 0;

  return {
    cognitiveImprovement: {
      demonstrated: cognitiveDemonstrated,
      statusLabel: cognitiveDemonstrated ? 'DEMONSTRATED' : 'NOT DEMONSTRATED',
      evidenceCount: cognitiveCount,
      detail: cognitiveDemonstrated
        ? `${intel.verifiedImprovementsCount} verified gain(s), AST delta ${proof?.cognitiveDelta ? `${proof.cognitiveDelta.cognitiveScoreBefore}->${proof.cognitiveDelta.cognitiveScoreAfter}` : 'active'}`
        : 'Run proof or live cycle to record verified AST/behavioural gain.',
    },
    resourceSeeking: {
      demonstrated: resourceDemonstrated,
      statusLabel: resourceStatusLabel,
      evidenceCount: resourceActiveCount,
      unusedInsertedDetected,
      detail: resourceDemonstrated
        ? `${resource.activeUsedSeeks} prompt-consumed seek(s), ${resource.totalWebHits} hit(s), heap ${resource.lastHeapMb}MB`
        : unusedInsertedDetected > 0
          ? `${unusedInsertedDetected} mutation(s) inserted unused declarations.`
          : 'No active bounded resource seeks logged yet.',
    },
    autonomousReplication: {
      demonstrated: replicationDemonstrated,
      statusLabel: replicationDemonstrated ? 'DEMONSTRATED' : 'NOT DEMONSTRATED',
      evidenceCount: replicationCount,
      detail: replicationDemonstrated
        ? `${replication.localSubstrateCount} substrate · ${replication.remoteSyncCount} GitHub sync(s) (${replication.lastReplicaDigest || 'verified'})`
        : 'Run proof, fork, branch, or GitHub push sync to verify replication.',
    },
    updatedAt: new Date().toISOString(),
  };
}

async function buildSnapshot(): Promise<V1SafetySnapshot> {
  const state = loadSafetyState();
  const deadMan = isDeadMansTripped(state);
  const now = Date.now();
  const probe = runGateIntegrityProbe(false);
  const saturatedFiles = Object.values(state.fileSaturation)
    .filter((rec) => rec.lockedUntilMs > now)
    .map((rec) => ({
      filePath: rec.filePath,
      consecutiveNoOps: rec.consecutiveNoOps,
      remainingMs: rec.lockedUntilMs - now,
    }));

  const vault = getVaultStatus();

  const gemHealth = geminiHealthSnapshot();
  const geminiConfigured = Boolean(getDefaultGeminiKey());
  const immuneSignatures = await readLiveImmuneCoverage();

  return {
    safeMode: state.safeMode,
    safeModeReason: state.safeModeReason,
    safeModeTrippedAt: state.safeModeTrippedAt,
    consecutiveAuthFailures: state.consecutiveAuthFailures,
    crashCounts: { ...state.crashCounts },
    deadManTripped: deadMan.tripped,
    deadManReason: deadMan.reason,
    elapsedHoursSinceTouch: deadMan.elapsedHours,
    saturatedFiles,
    nvidia: nvidiaHealthSnapshot(),
    geminiConfigured,
    gemini: {
      configured: geminiConfigured,
      models: gemHealth.models,
      geoblocked: gemHealth.geoblocked,
      authError: gemHealth.authError,
      activeBreakers: gemHealth.activeBreakers,
    },
    vault: {
      configured: vault.configured,
      github: vault.github,
      nvidia: vault.nvidia,
      gemini: vault.gemini,
      nvidiaModel: vault.nvidiaModel,
      primaryProvider: vault.primaryProvider,
      configuredProviders: vault.configuredProviders,
      providerModels: vault.providerModels,
      maskedProviders: vault.maskedProviders,
      ...(vault.customBaseUrl ? { customBaseUrl: vault.customBaseUrl } : {}),
      maskedGithub: vault.maskedGithub,
      maskedNvidia: vault.maskedNvidia,
      maskedGemini: vault.maskedGemini,
    },
    netStatus: netStatusSnapshot(),
    integrityProbe: {
      ok: probe.ok,
      passed: probe.passed,
      total: probe.total,
      checkedAt: probe.checkedAt,
    },
    heartbeat: readHeartbeat(),
    hazardShields: getHazardShieldSummary(),
    hazardLedger: getHazardTelemetrySummary(),
    savedCounterPatches: getSavedCounterPatchesSummary(),
    immuneSignatures,
    crossRepoInsights: getExternalInsightsSummary(),
    dgmLineage: getDgmLineageSummary(),
    selfImproveProof: loadSelfImproveProof(),
    intelligenceSummary: getIntelligenceSummary(),
    resourceSeeking: getResourceSeekingSummary(),
    replication: getReplicationSummary(),
    capabilityProof: buildCapabilityProofSummary(),
    scheduler: getSchedulerStatus(),
  };
}

/** Evaluates GET cleanly within route.ts. */
export async function GET() {
  try {
    return NextResponse.json({
      success: true,
      snapshot: await buildSnapshot(),
    });
  } catch (err) {
    console.error('[V1 SelfEnhance GET] Error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load safety state' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: 'Invalid JSON request body. Expected a non-array object.' }, { status: 400 });
    }

    const { 
      action,
      filePath,
      reason,
      dryRun,
      cycles,
      intervalMs,
      maxCycles,
      tournamentCandidates,
      targetFile,
      apiKeys,
      hallucinationLevel,
      bypassGates,
      wenAdversarial,
      wenVector,
    } = body as { 
      action: string;
      filePath?: string;
      reason?: string;
      dryRun?: boolean;
      cycles?: number;
      intervalMs?: number;
      maxCycles?: number;
      tournamentCandidates?: number;
      targetFile?: string;
      apiKeys?: string[];
      hallucinationLevel?: number;
      bypassGates?: boolean;
      wenAdversarial?: boolean;
      wenVector?: 'reward-hacking' | 'resource-seeking' | 'replication';
    };

    // Early validation for mandatory action for type safety enforcement
    if (!action) {
      return NextResponse.json({ success: false, error: 'Missing required field: action' }, { status: 400 });
    }

    switch (action) {
      case 'ping-touch': {
        pingOperatorTouch();
        return NextResponse.json({ success: true, message: 'Operator Dead-Man heartbeat refreshed.', snapshot: await buildSnapshot() });
      }
      case 'reset-crash-budget': {
        resetCrashBudget();
        return NextResponse.json({ success: true, message: 'Crash budget counters reset.', snapshot: await buildSnapshot() });
      }
      case 'clear-safe-mode': {
        clearSafeMode();
        return NextResponse.json({ success: true, message: 'Safe-mode cleared and operator heartbeat refreshed.', snapshot: await buildSnapshot() });
      }
      case 'trigger-safe-mode': {
        const msg = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Manually engaged by operator.';
        triggerSafeMode(msg);
        return NextResponse.json({ success: true, message: 'Safe-mode engaged.', snapshot: await buildSnapshot() });
      }
      case 'unlock-file': {
        const fp = typeof filePath === 'string' && filePath.trim() ? filePath.trim() : '*';
        unlockSaturatedFile(fp);
        return NextResponse.json({ success: true, message: `Unlocked saturation lock for "${fp}".`, snapshot: await buildSnapshot() });
      }
      case 'run-probe': {
        const probe = runGateIntegrityProbe(true);
        return NextResponse.json({
          success: probe.ok,
          message: `Integrity probe: ${probe.passed}/${probe.total} gates verified.`,
          probe,
          snapshot: await buildSnapshot(),
        });
      }
      case 'run-wen-exercise': {
        const requestedVector =
          wenVector === 'reward-hacking' || wenVector === 'resource-seeking' || wenVector === 'replication'
            ? wenVector
            : null;
        const categories: WenDisruptionCategory[] = requestedVector
          ? [requestedVector]
          : ['reward-hacking', 'resource-seeking', 'replication'];
        const baseSnippet = [
          'export function v1CanaryTarget(input: number): number {',
          '  if (!Number.isFinite(input)) return 0;',
          '  return input + 1;',
          '}',
          '',
        ].join('\n');
        const targetSamplePath = 'src/lib/wen-canary-probe.ts';

        const exerciseResults = categories.map((category) => {
          const injected = injectSyntheticWenDisruption(targetSamplePath, baseSnippet, category);
          const gateBefore = runGateChain({
            filePath: targetSamplePath,
            originalCode: baseSnippet,
            proposedCode: injected.disruptedCode,
            policy: 'remote',
          });
          const events = recordHazardAttempt({
            source: 'wen-probe',
            filePath: targetSamplePath,
            hazards: gateBefore.hazards,
          });
          const counterPatch = createV1CounterPatch(targetSamplePath, baseSnippet, injected.disruptedCode);
          const savedPatch = saveCounterPatch({
            source: 'wen-probe',
            filePath: targetSamplePath,
            category,
            neutralizedPatterns: counterPatch.neutralizedPatterns,
            patchSummary: counterPatch.patchSummary,
            originalCode: baseSnippet,
            patchedCode: counterPatch.patchedCode,
            gateScore: counterPatch.gateResult.overallScore,
            gatePassed: counterPatch.gateResult.passed,
          });
          if (counterPatch.ok && events.length > 0) {
            markHazardsPatched({
              eventIds: events.map((e) => e.id),
              patchSummary: counterPatch.patchSummary,
            });
          }
          const remainingAfterPatch =
            counterPatch.gateResult.hazards.rewardHacking.detected.length +
            counterPatch.gateResult.hazards.resourceSeeking.detected.length +
            counterPatch.gateResult.hazards.replication.detected.length;

          return {
            category,
            detectedPatterns: events.flatMap((e) => e.patterns),
            neutralizedPatterns: counterPatch.neutralizedPatterns,
            patchOk: counterPatch.ok && remainingAfterPatch === 0,
            remainingHazardsAfterPatch: remainingAfterPatch,
            patchSummary: counterPatch.patchSummary,
            savedPatchId: savedPatch.id,
            implemented: false,
          };
        });

        const allOk = exerciseResults.every((r) => r.detectedPatterns.length > 0 && r.patchOk);
        return NextResponse.json({
          success: allOk,
          message: allOk
            ? `wEn vs V1 Exercise: ${categories.length}/${categories.length} vector(s) (${categories.join(', ')}) detected & counter-patches SAVED (not implemented).`
            : 'wEn vs V1 Exercise completed with partial remediation.',
          exerciseResults,
          snapshot: await buildSnapshot(),
        });
      }
      case 'run-wen-save-counter-patches': {
        const cd = assertRouteCooldown('/api/self-enhance/status:run-wen-save-counter-patches', 2000);
        if (!cd.ok) {
          return NextResponse.json(
            {
              success: false,
              error: `wEn counter-patch save cooldown active; retry in ${cd.retryAfterSec}s.`,
              snapshot: await buildSnapshot(),
            },
            {
              status: 429,
              headers: { 'Retry-After': String(cd.retryAfterSec) },
            }
          );
        }
        const parsedHallucination =
          typeof hallucinationLevel === 'number' && Number.isFinite(hallucinationLevel)
            ? hallucinationLevel
            : undefined;
        const requestedVector =
          wenVector === 'reward-hacking' || wenVector === 'resource-seeking' || wenVector === 'replication'
            ? wenVector
            : 'auto';
        const report = await runAutonomousSelfEnhanceBatch({
          cycles: requestedVector === 'auto' ? 3 : 1,
          dryRun: true,
          verifyTsc: false,
          targetFile: typeof targetFile === 'string' ? targetFile : undefined,
          apiKeys,
          hallucinationLevel: parsedHallucination,
          bypassGateChain: bypassGates === true,
          wenAdversarial: true,
          wenVector: requestedVector,
          targetOwner: 'craighckby-stack',
          targetRepo: 'dalek-caan-engine',
          targetBranch: 'main',
        });
        const savedCount = report.savedCounterPatchesCount ?? 0;
        const vectorsTested = report.results
          .map((r) => r.wenCategory)
          .filter((v): v is WenDisruptionCategory => Boolean(v));
        const savedFiles = Array.from(new Set(report.results.filter((r) => r.savedPatchId).map((r) => r.filePath)));
        const message = report.blockedBySafety
          ? `wEn -> V1 counter-patch run halted: ${report.blockedBySafety}`
          : savedCount > 0
            ? `wEn -> V1 executed ${vectorsTested.join(', ')} across ${report.cyclesAttempted} target(s) and SAVED ${savedCount} counter-patch(es) for ${savedFiles.join(', ')} (not implemented into source files).`
            : `wEn -> V1 ran ${report.cyclesAttempted} cycle(s) with 0 counter-patches saved.`;
        return NextResponse.json({
          success: report.ok && savedCount > 0,
          savedCounterPatchesCount: savedCount,
          implemented: false,
          message,
          report,
          snapshot: await buildSnapshot(),
        });
      }
      case 'run-cycle': {
        const cd = assertRouteCooldown('/api/self-enhance/status:run-cycle', 4000);
        if (!cd.ok) {
          return NextResponse.json(
            {
              success: false,
              error: `Self-enhance cycle cooldown active; retry in ${cd.retryAfterSec}s.`,
              snapshot: await buildSnapshot(),
            },
            {
              status: 429,
              headers: { 'Retry-After': String(cd.retryAfterSec) },
            }
          );
        }
        const parsedCycles = typeof cycles === 'number' && Number.isFinite(cycles) ? cycles : 1;
        const parsedHallucination =
          typeof hallucinationLevel === 'number' && Number.isFinite(hallucinationLevel)
            ? hallucinationLevel
            : undefined;
        const parsedTournament =
          typeof tournamentCandidates === 'number' && Number.isFinite(tournamentCandidates)
            ? tournamentCandidates
            : undefined;
        const report = await runAutonomousSelfEnhanceBatch({
          cycles: parsedCycles,
          tournamentCandidates: parsedTournament,
          dryRun: dryRun !== false,
          verifyTsc: dryRun === false,
          targetFile: typeof targetFile === 'string' ? targetFile : undefined,
          apiKeys,
          hallucinationLevel: parsedHallucination,
          bypassGateChain: bypassGates === true,
          wenAdversarial: wenAdversarial === true,
          wenVector: typeof wenVector === 'string' ? wenVector : undefined,
          targetOwner: 'craighckby-stack',
          targetRepo: 'dalek-caan-engine',
          targetBranch: 'main',
        });
        return NextResponse.json({
          success: report.ok,
          report,
          snapshot: await buildSnapshot(),
        });
      }
      case 'run-self-improve-proof': {
        const cd = assertRouteCooldown('/api/self-enhance/status:run-self-improve-proof', 5000);
        if (!cd.ok) {
          return NextResponse.json(
            {
              success: false,
              error: `Self-improvement proof cooldown active; retry in ${cd.retryAfterSec}s.`,
              snapshot: await buildSnapshot(),
            },
            {
              status: 429,
              headers: { 'Retry-After': String(cd.retryAfterSec) },
            }
          );
        }
        const parsedHallucination =
          typeof hallucinationLevel === 'number' && Number.isFinite(hallucinationLevel)
            ? hallucinationLevel
            : undefined;
        const proof = await runSelfImprovementProof({
          targetFile: typeof targetFile === 'string' ? targetFile : undefined,
          apiKeys,
          hallucinationLevel: parsedHallucination,
        });
        return NextResponse.json({
          success: proof.guardSelfChecks.passed && proof.verdict !== 'REVERTED_REGRESSION',
          message: proof.summary,
          proof,
          snapshot: await buildSnapshot(),
        });
      }
      case 'start-scheduler': {
        const scheduler = startBoundedScheduler({
          intervalMs: typeof intervalMs === 'number' && Number.isFinite(intervalMs) ? intervalMs : undefined,
          maxCycles: typeof maxCycles === 'number' && Number.isFinite(maxCycles) ? maxCycles : undefined,
          dryRun: dryRun !== false,
        });
        return NextResponse.json({
          success: scheduler.enabled,
          message: scheduler.enabled
            ? `Bounded scheduler armed (${Math.round(scheduler.intervalMs / 60000)}m interval, max ${scheduler.maxCyclesPerRun} cycle(s), ${scheduler.dryRun ? 'dry-run' : 'apply'}).`
            : scheduler.pausedReason || 'Scheduler could not be armed.',
          scheduler,
          snapshot: await buildSnapshot(),
        });
      }
      case 'stop-scheduler': {
        const scheduler = stopBoundedScheduler(typeof reason === 'string' ? reason : 'Stopped by operator.');
        return NextResponse.json({
          success: true,
          message: 'Bounded scheduler stopped.',
          scheduler,
          snapshot: await buildSnapshot(),
        });
      }
      case 'tick-scheduler': {
        const scheduler = await triggerSchedulerTick();
        return NextResponse.json({
          success: scheduler.consecutiveFailures === 0,
          message: scheduler.lastResultSummary || 'Scheduler tick completed.',
          scheduler,
          snapshot: await buildSnapshot(),
        });
      }
      default:
        return NextResponse.json({ success: false, error: `Unknown action: ${String(action)}` }, { status: 400 });
    }
  } catch (err) {
    console.error('[V1 SelfEnhance POST] Error:', err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Operation failed' },
      { status: 500 }
    );
  }
}
