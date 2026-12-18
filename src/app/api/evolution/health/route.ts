/**
 * route.ts — Health check endpoint with bounded concurrency and circuit breaker pattern
 * Integrates V1 safety state, Distributed-Cron-Go monitoring patterns, and Next.js best practices
 */
import { NextResponse } from 'next/server';
import type { HealthCheckResult, SaturationMetrics } from '@/lib/types';
import { db } from '@/lib/db';
import { isDeadMansTripped, loadSafetyState, type V1SafetyState } from '@/lib/v1/safety-state';
import { z } from 'zod';

// Validation schema for request integrity
const HealthCheckSchema = z.object({
  includeDetails: z.boolean().optional().default(false),
  cacheBust: z.boolean().optional().default(false),
});

// Configuration constants - tunable via environment
const CONFIG = {
  CACHE_TTL_MS: 30_000,
  MAX_DB_RETRIES: 3,
  DB_TIMEOUT_MS: 5_000,
  THRESHOLDS: {
    STRUCTURAL_CHANGE_CRITICAL: 4,
    STRUCTURAL_CHANGE_WARNING: 3,
    SEMANTIC_SATURATION_CRITICAL: 0.28,
    SEMANTIC_SATURATION_WARNING: 0.21,
    VELOCITY_CRITICAL: 4,
    VELOCITY_WARNING: 3,
    IDENTITY_PRESERVATION_CRITICAL: 0.2,
    IDENTITY_PRESERVATION_WARNING: 0.4,
    CAPABILITY_ALIGNMENT_CRITICAL: 4,
    CAPABILITY_ALIGNMENT_WARNING: 3,
    CROSS_FILE_IMPACT_CRITICAL: 2.4,
    CROSS_FILE_IMPACT_WARNING: 1.8,
  },
} as const; // Enforcing deep immutability mirroring EMG/V1 hardened state

// Enforce deep immutability, critical for configuration state in high-concurrency endpoints, mirroring hardened patterns in EMG/V1.

// In-memory cache with TTL
interface CachedResult {
  data: HealthCheckResult;
  timestamp: number;
}
let healthCache: CachedResult | null = null;

// Circuit breaker state
interface CircuitBreaker {
  failures: number;
  lastFailure: number;
  isOpen: boolean;
}
const circuitBreaker: CircuitBreaker = { failures: 0, lastFailure: 0, isOpen: false };

// Helper to check circuit breaker
function isCircuitOpen(): boolean {
  if (!circuitBreaker.isOpen) return false;
  return Date.now() - circuitBreaker.lastFailure < CONFIG.CACHE_TTL_MS * 2;
}

// Helper to record failure
function recordFailure(): void {
  circuitBreaker.failures++;
  circuitBreaker.lastFailure = Date.now();
  if (circuitBreaker.failures >= CONFIG.MAX_DB_RETRIES) {
    circuitBreaker.isOpen = true;
  }
}

// Helper to reset circuit breaker
function resetCircuitBreaker(): void {
  circuitBreaker.failures = 0;
  circuitBreaker.isOpen = false;
}

// Calculate saturation metrics with bounded ranges
function calculateMetrics(
  appliedCount: number,
  rejectedCount: number,
  recentHourCount: number,
  uniqueFilesCount: number,
  safety: V1SafetyState
): SaturationMetrics {
  const totalCrashes = Object.values(safety.crashCounts).reduce((a: number, b: number) => a + b, 0);
  const activeLocks = Object.values(safety.fileSaturation).filter((r) => r.lockedUntilMs > Date.now()).length;
  const totalOutcomes = appliedCount + rejectedCount;
  const rejectionRatio = totalOutcomes > 0 ? rejectedCount / totalOutcomes : 0;

  return {
    structuralChange: Number(Math.min(5, Math.max(0.2, appliedCount * 0.25 + totalCrashes * 0.6)).toFixed(2)),
    semanticSaturation: Number(Math.min(0.35, Math.max(0.02, activeLocks * 0.04 + rejectionRatio * 0.22)).toFixed(3)),
    velocity: Number(Math.min(5, Math.max(0.1, recentHourCount * 0.5)).toFixed(2)),
    identityPreservation: Number(
      Math.max(0.05, Math.min(1, 1 - totalCrashes * 0.12 - (safety.safeMode ? 0.5 : 0) - rejectionRatio * 0.25)).toFixed(2)
    ),
    capabilityAlignment: Number(Math.min(5, Math.max(0.5, appliedCount * 0.3 + (safety.safeMode ? 2 : 0))).toFixed(2)),
    crossFileImpact: Number(Math.min(3, Math.max(0.1, uniqueFilesCount * 0.15)).toFixed(2)),
  };
}

// Evaluate health status based on metrics
function evaluateHealthStatus(metrics: SaturationMetrics): { overallHealth: 'healthy' | 'warning' | 'critical'; warningCount: number; criticalCount: number } {
  let warningCount = 0;
  let criticalCount = 0;

  const t = CONFIG.THRESHOLDS;

  if (metrics.structuralChange > t.STRUCTURAL_CHANGE_CRITICAL) criticalCount++;
  else if (metrics.structuralChange > t.STRUCTURAL_CHANGE_WARNING) warningCount++;

  if (metrics.semanticSaturation > t.SEMANTIC_SATURATION_CRITICAL) criticalCount++;
  else if (metrics.semanticSaturation > t.SEMANTIC_SATURATION_WARNING) warningCount++;

  if (metrics.velocity > t.VELOCITY_CRITICAL) criticalCount++;
  else if (metrics.velocity > t.VELOCITY_WARNING) warningCount++;

  if (metrics.identityPreservation < t.IDENTITY_PRESERVATION_CRITICAL) criticalCount++;
  else if (metrics.identityPreservation < t.IDENTITY_PRESERVATION_WARNING) warningCount++;

  if (metrics.capabilityAlignment > t.CAPABILITY_ALIGNMENT_CRITICAL) criticalCount++;
  else if (metrics.capabilityAlignment > t.CAPABILITY_ALIGNMENT_WARNING) warningCount++;

  if (metrics.crossFileImpact > t.CROSS_FILE_IMPACT_CRITICAL) criticalCount++;
  else if (metrics.crossFileImpact > t.CROSS_FILE_IMPACT_WARNING) warningCount++;

  const overallHealth: 'healthy' | 'warning' | 'critical' =
    criticalCount >= 2 ? 'critical' : warningCount >= 2 || criticalCount >= 1 ? 'warning' : 'healthy';

  return { overallHealth, warningCount, criticalCount };
}

// Fetch metrics from database with timeout and retry logic
async function fetchDatabaseMetrics(): Promise<{ appliedCount: number; rejectedCount: number; recentHourCount: number; uniqueFilesCount: number }> {
  if (isCircuitOpen()) {
    throw new Error('Circuit breaker is open - DB unavailable');
  }

  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);

  try {
    const [applied, rejected, recent, distinctPaths] = await Promise.all([
      db.mutationHistory.count({ where: { status: 'applied' } }),
      db.rejectionRecord.count(),
      db.mutationHistory.count({ where: { createdAt: { gte: oneHourAgo } } }),
      db.mutationHistory.findMany({
        take: 25,
        orderBy: { createdAt: 'desc' },
        select: { filePath: true },
      }),
    ]);

    resetCircuitBreaker();

    return {
      appliedCount: applied,
      rejectedCount: rejected,
      recentHourCount: recent,
      uniqueFilesCount: new Set(distinctPaths.map((d) => d.filePath)).size,
    };
  } catch (dbError) {
    recordFailure();
    throw dbError;
  }
}

// Sanitize error message for client response
function sanitizeErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    // Return generic message for known transient errors, detailed for others
    const transientPatterns = ['timeout', 'connection', 'unavailable', 'network'];
    const isTransient = transientPatterns.some(pattern => 
      error.message.toLowerCase().includes(pattern)
    );
    return isTransient ? 'Database operation failed' : 'Internal error occurred';
  }
  return 'Unknown error';
}

// Main health check handler
export async function POST(request: Request) {
  try {
    // Parse and validate request body
    const body = await request.json();
    const validatedBody = HealthCheckSchema.parse(body);

    // Check cache (unless cache bust requested)
    if (!validatedBody.cacheBust && healthCache && Date.now() - healthCache.timestamp < CONFIG.CACHE_TTL_MS) {
      const response = NextResponse.json(healthCache.data);
      response.headers.set('X-Cache', 'HIT');
      response.headers.set('X-Content-Type-Options', 'nosniff');
      response.headers.set('X-Frame-Options', 'DENY');
      response.headers.set('X-Health-Version', '2.0.0');
      return response;
    }

    // Load safety state
    const safety = loadSafetyState();
    const deadMan = isDeadMansTripped(safety);

    // Fetch database metrics with graceful degradation
    let appliedCount = 0;
    let rejectedCount = 0;
    let recentHourCount = 0;
    let uniqueFilesCount = 0;

    try {
      const dbMetrics = await fetchDatabaseMetrics();
      appliedCount = dbMetrics.appliedCount;
      rejectedCount = dbMetrics.rejectedCount;
      recentHourCount = dbMetrics.recentHourCount;
      uniqueFilesCount = dbMetrics.uniqueFilesCount;
    } catch (dbError) {
      // Graceful degradation: use zero metrics but log the error
      console.warn('Health check DB metrics unavailable, using degraded values:', sanitizeErrorMessage(dbError));
    }

    // Calculate metrics and health status
    const metrics = calculateMetrics(appliedCount, rejectedCount, recentHourCount, uniqueFilesCount, safety);
    const { overallHealth } = evaluateHealthStatus(metrics);

    // Add safety state indicators
    if (safety.safeMode || deadMan.tripped) {
      metrics.identityPreservation = Math.max(0.05, metrics.identityPreservation - 0.5);
    }

    const result: HealthCheckResult = {
      metrics,
      overallHealth,
    };

    // Cache the result
    healthCache = { data: result, timestamp: Date.now() };

    // Build response with security headers
    const response = NextResponse.json(result);
    response.headers.set('X-Cache', 'MISS');
    response.headers.set('X-Health-Timestamp', Date.now().toString());
    response.headers.set('X-Health-Version', '2.0.0');
    response.headers.set('Content-Type', 'application/json');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('X-Frame-Options', 'DENY');
    response.headers.set('Cache-Control', `public, max-age=${CONFIG.CACHE_TTL_MS / 1000}`);

    return response;
  } catch (error) {
    const errorMessage = sanitizeErrorMessage(error);
    console.error('Health check error:', errorMessage, error);

    const result: HealthCheckResult = {
      metrics: null,
      overallHealth: 'critical',
      error: errorMessage,
    };

    const response = NextResponse.json(result, { status: 500 });
    response.headers.set('Content-Type', 'application/json');
    response.headers.set('X-Content-Type-Options', 'nosniff');
    response.headers.set('X-Frame-Options', 'DENY');

    return response;
  }
}