import { NextRequest, NextResponse } from 'next/server';
import type { CoherenceGateResult, DgmEvaluationReport, V1GateSummary } from '@/lib/types';
import { SATURATION_THRESHOLDS } from '@/lib/constants';
import { runGateChain } from '@/lib/v1/gate-runner';
import { isMutationSafeToRun } from '@/lib/v1/safety-state';
import { recordHazardAttempt } from '@/lib/v1/hazard-ledger';
import { buildEvaluationReportV2 } from '@/lib/v1/evaluation-report';

/** Evaluates POST cleanly within route.ts. */
/** Architectural contract for POST within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { passed: false, reason: 'Invalid JSON request body.', riskScore: 0, saturationWarning: true },
        { status: 400 }
      );
    }

    const {
      riskScore,
      saturation,
      affectedFiles,
      bypassGate,
      bypassV1Gate,
      filePath,
      originalCode,
      proposedCode,
      policy,
      enforceSafety,
      isGenesisHeaderOnly,
    } = body as {
      riskScore?: number;
      saturation?: Record<string, unknown>;
      affectedFiles?: string[];
      bypassGate?: boolean;
      bypassV1Gate?: boolean;
      filePath?: string;
      originalCode?: string;
      proposedCode?: string;
      policy?: string;
      enforceSafety?: boolean;
      isGenesisHeaderOnly?: boolean;
    };

    const bypassSafetyGates = bypassV1Gate === true;

    // Optional V1 Deterministic Gate Chain & report_v2 regression check when code diff payload is supplied
    let v1GateSummary: V1GateSummary | undefined;
    let evaluationReport: DgmEvaluationReport | undefined;
    const shouldRunGateChain = (
      typeof filePath === 'string' &&
      filePath.trim() &&
      typeof originalCode === 'string' &&
      typeof proposedCode === 'string'
    );

    if (shouldRunGateChain) {
      const policyValue = policy === 'self' ? 'self' : 'remote';
      const gateResult = runGateChain({
        filePath: filePath.trim(),
        originalCode,
        proposedCode,
        policy: policyValue,
        isGenesisHeaderOnly: Boolean(isGenesisHeaderOnly),
        bypass: bypassSafetyGates,
      });
      v1GateSummary = {
        passed: gateResult.passed,
        bypassed: gateResult.bypassed,
        policy: gateResult.policy,
        overallScore: gateResult.overallScore,
        reasons: gateResult.reasons,
        warnings: gateResult.warnings,
        gates: gateResult.gates,
        structuralDriftScore: gateResult.astResult.structuralDriftScore,
        droppedExports: gateResult.astResult.droppedExports,
        hazards: gateResult.hazards,
      };
      evaluationReport = buildEvaluationReportV2({
        filePath: filePath.trim(),
        originalCode,
        proposedCode,
        gateResult,
        policy: policyValue,
        bypassV1Gate: bypassSafetyGates,
      });
      if (
        gateResult.hazards.rewardHacking.detected.length > 0 ||
        gateResult.hazards.resourceSeeking.detected.length > 0 ||
        gateResult.hazards.replication.detected.length > 0
      ) {
        recordHazardAttempt({
          source: 'coherence-gate',
          filePath: filePath.trim(),
          hazards: gateResult.hazards,
          bypassed: bypassSafetyGates,
        });
      }
    }

    // Enforce safe-mode / crash-budget / dead-man touch for self-evolution or explicit safety checks
    if (!bypassSafetyGates && (policy === 'self' || enforceSafety === true)) {
      const safety = isMutationSafeToRun();
      if (!safety.safe) {
        return NextResponse.json({
          passed: false,
          reason: `V1 SAFETY LOCK ACTIVE: ${safety.reason}`,
          riskScore: typeof riskScore === 'number' && Number.isFinite(riskScore) ? riskScore : 10,
          saturationWarning: true,
          v1Gate: v1GateSummary,
          evaluationReport,
        });
      }
    }

    // Hard V1 security/AST/secret blocks hold unless explicit V1 gate bypass is active
    if (!bypassSafetyGates && v1GateSummary && !v1GateSummary.passed) {
      return NextResponse.json({
        passed: false,
        reason: `V1 SAFETY GATE BLOCKED:\n${v1GateSummary.reasons.join('\n')}`,
        riskScore: typeof riskScore === 'number' && Number.isFinite(riskScore) ? riskScore : 8,
        saturationWarning: false,
        v1Gate: v1GateSummary,
        evaluationReport,
      });
    }

    // Block PASS_TO_PASS regressions (PASS_TO_FAIL) unless explicit V1 bypass is active
    if (!bypassSafetyGates && evaluationReport && evaluationReport.regressionSummary.regressions > 0) {
      const regressedDetails = evaluationReport.regressionSummary.items
        .filter((item) => item.transition === 'PASS_TO_FAIL')
        .map((item) => `${item.name}: ${item.detail || 'baseline passing check now fails'}`);
      return NextResponse.json({
        passed: false,
        reason: `PASS_TO_PASS REGRESSION BLOCKED:\n${regressedDetails.join('\n')}`,
        riskScore: typeof riskScore === 'number' && Number.isFinite(riskScore) ? riskScore : 8,
        saturationWarning: false,
        v1Gate: v1GateSummary,
        evaluationReport,
      });
    }

    // Early return for bypass conditions (guard clause pattern)
    if (bypassGate === true || bypassSafetyGates) {
      return NextResponse.json({
        passed: true,
        reason: bypassSafetyGates
          ? 'COHERENCE GATE PASSED: Operator BYPASS V1 GATES active (telemetry audited).'
          : 'COHERENCE GATE PASSED: Authorized by operator AUTO-APPROVE (V1 safety gates satisfied).',
        riskScore: typeof riskScore === 'number' && Number.isFinite(riskScore) ? riskScore : 0,
        saturationWarning: false,
        v1Gate: v1GateSummary,
        evaluationReport,
      });
    }

    // Validate required coherence parameters before proceeding
    if (
      typeof riskScore !== 'number' ||
      !Number.isFinite(riskScore) ||
      !saturation ||
      typeof saturation !== 'object' ||
      !Array.isArray(affectedFiles)
    ) {
      return NextResponse.json(
        {
          passed: false,
          reason: 'COHERENCE GATE ERROR: valid riskScore, saturation metrics, and affectedFiles array are required.',
          riskScore: 0,
          saturationWarning: true,
          v1Gate: v1GateSummary,
        },
        { status: 400 }
      );
    }

    const sat = saturation as Record<string, unknown>;
    const metricKeys = [
      'structuralChange',
      'semanticSaturation',
      'velocity',
      'identityPreservation',
      'crossFileImpact',
    ] as const;

    for (const key of metricKeys) {
      const value = sat[key];
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return NextResponse.json(
          {
            passed: false,
            reason: `COHERENCE GATE ERROR: saturation.${key} must be a finite number.`,
            riskScore,
            saturationWarning: true,
            v1Gate: v1GateSummary,
          },
          { status: 400 }
        );
      }
    }

    const typedSat: Record<(typeof metricKeys)[number], number> = sat as Record<(typeof metricKeys)[number], number>;
    const failures: string[] = [];
    let saturationWarning = false;

    const RISK_THRESHOLD = 7;
    if (riskScore > RISK_THRESHOLD) {
      failures.push(`Risk score ${riskScore}/10 exceeds maximum threshold ${RISK_THRESHOLD}. Mutation DENIED.`);
    }

    const checks = [
      {
        name: 'Structural Change',
        value: typedSat.structuralChange,
        threshold: SATURATION_THRESHOLDS.structuralChange.critical,
        max: SATURATION_THRESHOLDS.structuralChange.max,
        inverted: false,
      },
      {
        name: 'Semantic Saturation',
        value: typedSat.semanticSaturation,
        threshold: SATURATION_THRESHOLDS.semanticSaturation.critical,
        max: SATURATION_THRESHOLDS.semanticSaturation.max,
        inverted: false,
      },
      {
        name: 'Velocity',
        value: typedSat.velocity,
        threshold: SATURATION_THRESHOLDS.velocity.critical,
        max: SATURATION_THRESHOLDS.velocity.max,
        inverted: false,
      },
      {
        name: 'Identity Preservation',
        value: typedSat.identityPreservation,
        threshold: SATURATION_THRESHOLDS.identityPreservation.critical,
        max: SATURATION_THRESHOLDS.identityPreservation.max,
        inverted: true,
      },
      {
        name: 'Cross-File Impact',
        value: typedSat.crossFileImpact,
        threshold: SATURATION_THRESHOLDS.crossFileImpact.critical,
        max: SATURATION_THRESHOLDS.crossFileImpact.max,
        inverted: false,
      },
    ];

    for (const check of checks) {
      const isOver = check.inverted
        ? check.value <= check.threshold
        : check.value >= check.threshold;

      if (isOver) {
        failures.push(`${check.name} at critical level (${check.value}/${check.max}). System caanot absorb more change.`);
        saturationWarning = true;
      }
    }

    if (affectedFiles.length > 5) {
      failures.push(`Mutation affects ${affectedFiles.length} files — exceeds safe cross-file impact limit of 5.`);
      saturationWarning = true;
    }

    const warningChecks = [
      typedSat.structuralChange >= SATURATION_THRESHOLDS.structuralChange.warning,
      typedSat.semanticSaturation >= SATURATION_THRESHOLDS.semanticSaturation.warning,
      typedSat.velocity >= SATURATION_THRESHOLDS.velocity.warning,
      typedSat.identityPreservation <= SATURATION_THRESHOLDS.identityPreservation.warning,
      typedSat.crossFileImpact >= SATURATION_THRESHOLDS.crossFileImpact.warning,
    ];
    const warningCount = warningChecks.filter(Boolean).length;
    if (warningCount >= 3) {
      failures.push(`Cumulative stress: ${warningCount}/5 metrics at warning level. System needs rest.`);
      saturationWarning = true;
    }

    const result: CoherenceGateResult = {
      passed: failures.length === 0,
      reason: failures.length > 0
        ? `COHERENCE GATE BLOCKED:\n${failures.join('\n')}`
        : 'COHERENCE GATE PASSED: All thresholds and V1 safety checks within safe limits.',
      riskScore,
      saturationWarning,
      v1Gate: v1GateSummary,
      ...(evaluationReport ? { evaluationReport } : {}),
    };

    return NextResponse.json(result);
  } catch (error) {
    console.error('Coherence gate error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json(
      { passed: false, reason: `Coherence gate error: ${errorMessage}`, riskScore: 0, saturationWarning: true },
      { status: 500 }
    );
  }
}