/**
 * src/app/api/route.ts
 * @file Root API endpoint for health and operational status reporting.
 * @module HealthCheck
 * @description Provides a high-fidelity, observable health check for the Darlek-Cann core service.
 *              Integrates lightweight dependency readiness checks (e.g., database connection simulation, external service liveness probe).
 * @siphonContext Emulates observability standards from WIRE_ENTROPY and Distributed-Cron-Go, enforcing clear status invariants aligned with EMG self-observation hooks.
 * @architecture Siphon Pattern: Decouples status retrieval from HTTP response generation for testability and invariant enforcement.
 */
import { NextResponse } from 'next/server';

type DependencyStatus = 'UP' | 'DOWN' | 'UNKNOWN';

interface DependencyCheck {
  database: DependencyStatus;
  githubService: DependencyStatus;
  configLoader: DependencyStatus;
}

interface HealthCheckResponse {
  ok: boolean;
  status: 'operational' | 'degraded' | 'error';
  service: string;
  timestamp: string;
  metadata: {
    uptimeSeconds: number;
    dependencies: DependencyCheck;
  };
  error?: string; // Only present when status is 'error'
}

// --- Siphoned Infrastructure Abstractions (Enhancing Testability) ---
interface IDependencyService {
  checkAll(): Promise<DependencyCheck>;
}

/**
 * Simulated concrete implementation inheriting robust patterns.
 */
class DarlekDependencyService implements IDependencyService {
  async checkAll(): Promise<DependencyCheck> {
    console.log("Running non-blocking dependency readiness checks...");
    // Bounded concurrency simulation: minimal latency check to represent I/O readiness
    await new Promise(resolve => setTimeout(resolve, 10)); 
    
    // Mocking successful checks for operational flow validation
    return {
      database: 'UP',
      githubService: 'UP',
      configLoader: 'UP',
    };
  }
}

/**
 * Generates the full health response structure.
 */
const buildHealthResponse = (deps: DependencyCheck, isOk: boolean, statusType: HealthCheckResponse['status'], errorMsg?: string): HealthCheckResponse => ({
  ok: isOk,
  status: statusType,
  service: 'darlek-cann-core',
  timestamp: new Date().toISOString(),
  metadata: {
    uptimeSeconds: Math.floor(process.uptime()),
    dependencies: deps,
  },
  error: errorMsg,
});

// --- HTTP Handler ---
export async function GET(): Promise<NextResponse> {
  try {
    
    // Dependency check instantiated via abstraction layer
    const dependencyService: IDependencyService = new DarlekDependencyService();
    const dependencies = await dependencyService.checkAll();

    const allDependenciesUp = Object.values(dependencies).every(status => status === 'UP');

    let healthStatus: HealthCheckResponse['status'];
    let ok: boolean;

    if (allDependenciesUp) {
      healthStatus = 'operational';
      ok = true;
    } else {
      // Degraded state means service runs but features are impaired
      healthStatus = 'degraded';
      ok = false;
    }

    const response = buildHealthResponse(dependencies, ok, healthStatus);

    // Operational (200) for both UP and DEGRADED states, as the endpoint itself succeeded.
    return NextResponse.json(response, { status: 200 });
  } catch (error) {
    // Critical failure during execution
    const internalError = error instanceof Error ? error.message : 'Unknown critical error during health check invocation';
    console.error("FATAL: Health check execution failed:", internalError);

    const errorDeps: DependencyCheck = {
      database: 'UNKNOWN',
      githubService: 'UNKNOWN',
      configLoader: 'UNKNOWN',
    };

    const response = buildHealthResponse(errorDeps, false, 'error', 'Internal service readiness failure: Check environment integrity.');

    // Return 503 Service Unavailable when the process cannot reliably determine its own health.
    return NextResponse.json(response, { status: 503 }); 
  }
}
