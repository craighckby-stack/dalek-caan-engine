/**
 * src/app/api/route.ts
 * @file Root API endpoint for health and operational status reporting.
 * @module HealthCheck
 * @description Provides a real-time health check for the Dalek Caan core service
 *              using the gate integrity probe, encrypted vault status, GitHub token presence, and safety state.
 * @siphonContext Emulates observability standards from WIRE_ENTROPY and Distributed-Cron-Go, enforcing clear status invariants aligned with EMG self-observation hooks.
 * @architecture Siphon Pattern: Decouples status retrieval from HTTP response generation for testability and invariant enforcement.
 */
import { NextResponse } from 'next/server';
import { getVaultStatus } from '@/lib/v1/token-vault';
import { loadSafetyState } from '@/lib/v1/safety-state';
import { runGateIntegrityProbe } from '@/lib/v1/gate-integrity-probe';

type DependencyStatus = 'UP' | 'DOWN' | 'UNKNOWN';

interface DependencyCheck {
  integrityProbe: DependencyStatus;
  vaultStorage: DependencyStatus;
  githubService: DependencyStatus;
  safetyState: DependencyStatus;
}

interface HealthCheckResponse {
  ok: boolean;
  status: 'operational' | 'degraded' | 'error';
  service: string;
  timestamp: string;
  metadata: {
    uptimeSeconds: number;
    dependencies: DependencyCheck;
    configuredProviders?: string[];
  };
  error?: string;
}

function runRealReadinessChecks(): {
  dependencies: DependencyCheck;
  configuredProviders: string[];
} {
  const probe = runGateIntegrityProbe(false);
  const vault = getVaultStatus();
  const safety = loadSafetyState();

  return {
    dependencies: {
      integrityProbe: probe.ok ? 'UP' : 'DOWN',
      vaultStorage: vault.storage === 'aes-256-gcm' ? 'UP' : 'UNKNOWN',
      githubService: vault.github ? 'UP' : 'UNKNOWN',
      safetyState: safety.safeMode ? 'DOWN' : 'UP',
    },
    configuredProviders: vault.configuredProviders || [],
  };
}

const buildHealthResponse = (
  deps: DependencyCheck,
  isOk: boolean,
  statusType: HealthCheckResponse['status'],
  configuredProviders?: string[],
  errorMsg?: string
): HealthCheckResponse => ({
  ok: isOk,
  status: statusType,
  service: 'dalek-caan-core',
  timestamp: new Date().toISOString(),
  metadata: {
    uptimeSeconds: Math.floor(process.uptime()),
    dependencies: deps,
    ...(configuredProviders ? { configuredProviders } : {}),
  },
  ...(errorMsg ? { error: errorMsg } : {}),
});

export async function GET(): Promise<NextResponse> {
  try {
    const { dependencies, configuredProviders } = runRealReadinessChecks();
    const hasDown = Object.values(dependencies).some((status) => status === 'DOWN');
    const healthStatus: HealthCheckResponse['status'] = hasDown ? 'degraded' : 'operational';
    const response = buildHealthResponse(dependencies, !hasDown, healthStatus, configuredProviders);

    return NextResponse.json(response, { status: 200 });
  } catch (error) {
    const internalError = error instanceof Error ? error.message : 'Unknown critical error during health check invocation';
    console.error('FATAL: Health check execution failed:', internalError);

    const errorDeps: DependencyCheck = {
      integrityProbe: 'UNKNOWN',
      vaultStorage: 'UNKNOWN',
      githubService: 'UNKNOWN',
      safetyState: 'UNKNOWN',
    };

    const response = buildHealthResponse(
      errorDeps,
      false,
      'error',
      undefined,
      'Internal service readiness failure: Check environment integrity.'
    );

    return NextResponse.json(response, { status: 503 });
  }
}
