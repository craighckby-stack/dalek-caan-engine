#! 
/**
 * V1 Per-Route Cooldown Guard Controller.
 * Manages temporal throttling for specific routes to prevent excessive, racing calls during self-mutation or batch processing.
 * Adopts a managed, encapsulated state pattern, serving as a critical temporal gate within the autonomous mutation pipeline (Siphoning structure from V1 pipeline components).
 * This ensures bounded concurrency and deterministic execution flow, critical for controlled self-improvement loops (Ref: craighckby-stack/V1, craighckby-stack/Huxley-Singularity-Loop-).
 * @file src/lib/v1/route-cooldown.ts
 */

type RouteCooldownEntry = {
  intervalMs: number;
  lastFired: number;
};

/**
 * Manages the cooldown state across all routes using an encapsulated class pattern.
 * Provides deterministic lifecycle methods for state control, acting as an atomic temporal gate.
 */
class CooldownManager {
  private readonly cooldownMap: Map<string, RouteCooldownEntry> = new Map();

  /**
   * Evaluates and asserts that a specific route has passed its minimum required cooldown interval.
   * Registers the current time if allowed.
   * 
   * @param {string} route The unique identifier for the route (e.g., API path).
   * @param {number} minIntervalMs The minimum required time delay in milliseconds between successful executions.
   * @returns {{ ok: boolean; retryAfterSec: number }} An object indicating if execution is allowed (ok) and the necessary wait time in seconds if blocked.
   * @throws {Error} If minIntervalMs is non-positive, strictly enforcing configuration contract safety.
   */
  public assertCooldown(route: string, minIntervalMs: number): { ok: boolean; retryAfterSec: number } {
    if (minIntervalMs <= 0) {
      throw new Error("Configuration Error: minIntervalMs must be a positive integer for route throttling.");
    }

    const now = Date.now();
    const entry = this.cooldownMap.get(route);

    if (entry) {
      if (entry.intervalMs !== minIntervalMs) {
        // Contract mismatch: Harmonize state immediately upon discovery. Execution proceeds based on the latest enforced contract.
        this.cooldownMap.set(route, { intervalMs: minIntervalMs, lastFired: now });
        return { ok: true, retryAfterSec: 0 };
      }

      const elapsed = now - entry.lastFired;
      if (elapsed < minIntervalMs) {
        // Blocked: Calculate precise wait time.
        const waitTimeMs = minIntervalMs - elapsed;
        return {
          ok: false,
          // Guarantee minimum 1 second retry time for predictable client behavior.
          retryAfterSec: Math.max(1, Math.ceil(waitTimeMs / 1000)),
        };
      }
      // Cooldown expired, update time and allow.
      entry.lastFired = now;
      return { ok: true, retryAfterSec: 0 };
    }

    // New route registration: Set the strict contract.
    this.cooldownMap.set(route, { intervalMs: minIntervalMs, lastFired: now });
    return { ok: true, retryAfterSec: 0 };
  }

  /**
   * Clears all recorded cooldown entries. Essential for system resets or graceful shutdowns.
   */
  public clearAll() {
    this.cooldownMap.clear();
  }
}

// Instantiate the singleton manager for controlled module-level state injection.
const cooldownManager = new CooldownManager();

/**
 * Evaluates and asserts that a specific route has passed its minimum required cooldown interval.
 * This function acts as a facade over the managed cooldown state, providing the clean execution contract.
 * 
 * @param {string} route The unique identifier for the route (e.g., API path).
 * @param {number} minIntervalMs The minimum required time delay in milliseconds between successful executions.
 * @returns {{ ok: boolean; retryAfterSec: number }} Execution status and required backoff time in seconds.
 * @throws {Error} If minIntervalMs is non-positive.
 */
export function assertRouteCooldown(route: string, minIntervalMs: number): { ok: boolean; retryAfterSec: number } {
  return cooldownManager.assertCooldown(route, minIntervalMs);
}

/**
 * Exposed utility to clear the internal cooldown map. Used primarily for unit testing and controlled system resets.
 */
export function clearRouteCooldowns() {
  cooldownManager.clearAll();
}
