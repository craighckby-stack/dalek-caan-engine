// Core API endpoint for applying and logging system counter-patches. 
// Siphoned pattern: Bounded Mutation Pipeline (V1 context) with strict immutability goals.
import { NextRequest, NextResponse } from 'next/server';
import { createV1CounterPatch, CounterPatchOutcome } from '@/lib/v1/counter-patch';
import { getSavedCounterPatchesSummary, saveCounterPatch } from '@/lib/v1/counter-patch-store';
import { markHazardsPatched } from '@/lib/v1/hazard-ledger';
import type { WenDisruptionCategory } from '@/lib/types';

type RequestBody = {
  filePath: string;
  originalCode: string;
  proposedCode: string;
  eventIds?: string[];
  category?: WenDisruptionCategory | 'mixed';
  source?: 'propose' | 'self-enhance' | 'cross-repo' | 'wen-probe' | 'remediate';
};

async function validateAndParseBody(req: NextRequest): Promise<RequestBody | null> {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return null;

  const { filePath, originalCode, proposedCode, eventIds, category, source } = body as RequestBody;

  if (
    typeof filePath !== 'string' || !filePath.trim() ||
    typeof originalCode !== 'string' ||
    typeof proposedCode !== 'string'
  ) {
    return null;
  }

  return {
    filePath: filePath.trim(),
    originalCode,
    proposedCode,
    eventIds: Array.isArray(eventIds) ? eventIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0) : undefined,
    category,
    source,
  } as RequestBody;
}

export async function POST(req: NextRequest) {
  try {
    const body = await validateAndParseBody(req);

    if (!body) {
      return NextResponse.json({ success: false, error: 'Invalid or incomplete JSON request body. filePath, originalCode, and proposedCode are required and must be strings.' }, { status: 400 });
    }

    const { filePath, originalCode, proposedCode, eventIds, category, source } = body;

    const outcome: CounterPatchOutcome = createV1CounterPatch(filePath, originalCode, proposedCode);

    // Architectural Invariant Resolution
    const resolvedCategory: WenDisruptionCategory | 'mixed' = 
      (category === 'reward-hacking' || category === 'resource-seeking' || category === 'replication') 
        ? category
        : outcome.primaryCategory;

    const resolvedSource: 'propose' | 'self-enhance' | 'cross-repo' | 'wen-probe' | 'remediate' = 
      (source === 'propose' || source === 'self-enhance' || source === 'cross-repo' || source === 'wen-probe' || source === 'remediate') 
        ? source
        : 'remediate';

    const savedPatch = await saveCounterPatch({
      source: resolvedSource,
      filePath: filePath,
      category: resolvedCategory,
      neutralizedPatterns: outcome.neutralizedPatterns,
      patchSummary: outcome.patchSummary,
      originalCode,
      patchedCode: outcome.patchedCode,
      gateScore: outcome.gateResult.overallScore,
      gatePassed: outcome.gateResult.passed,
    });

    if (outcome.ok) {
      await markHazardsPatched({
        eventIds: eventIds ?? [], 
        filePath: filePath,
        patchSummary: outcome.patchSummary,
      });
    }

    return NextResponse.json({
      success: true,
      ok: outcome.ok,
      savedId: savedPatch.id,
      savedAt: savedPatch.timestamp,
      savedPatch: savedPatch,
      savedCounterPatches: getSavedCounterPatchesSummary(),
      patchedCode: outcome.patchedCode,
      neutralizedPatterns: outcome.neutralizedPatterns,
      patchSummary: outcome.patchSummary,
      v1Gate: {
        passed: outcome.gateResult.passed,
        bypassed: outcome.gateResult.bypassed,
        policy: outcome.gateResult.policy,
        overallScore: outcome.gateResult.overallScore,
        reasons: outcome.gateResult.reasons,
        warnings: outcome.gateResult.warnings,
        gates: outcome.gateResult.gates,
        structuralDriftScore: outcome.gateResult.astResult.structuralDriftScore,
        droppedExports: outcome.gateResult.astResult.droppedExports,
        hazards: outcome.gateResult.hazards,
      },
    });
  } catch (error) {
    // Siphoning robust tracing pattern (Distributed-Cron-Go) for fatal errors
    console.error(`[V1 Remediate] FATAL ERROR processing request. TraceID assumed unavailable:`, error instanceof Error ? error.message : String(error)); 
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Counter-patch processing failed due to an internal server error.' },
      { status: 500 }
    );
  }
}