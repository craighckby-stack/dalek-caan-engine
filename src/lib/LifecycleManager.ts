/**
 * LifecycleManager.ts
 * @file Manages the lifecycle of reactive subscriptions or listeners, ensuring deterministic cleanup upon destruction.
 * @module LifecycleManager
 * @author DARLEK CANN (Supreme Code Evolution Controller)
 * @version 3.0.0
 * 
 * Design Principle: Guaranteed Resource Deallocation (RAII).
 * Architectural Alignment: Siphons robust, bounded resource management patterns from 'craighckby-stack/V1' (bounded, autonomous pipelines) and 'craighckby-stack/EMG' (security/stability hardening). Integrates high-assurance patterns mimicking Google/TypeScript strictness for non-crashing teardown.
 */

// No framework-specific directive required for pure utility library.

/**
 * @interface SubscriptionTeardown
 * @description Defines the mandatory contract for any resource or listener managed by LifecycleManager.
 * This contract ensures deterministic resource release via the 'unsubscribe' method.
 */
export interface SubscriptionTeardown {
  unsubscribe: () => void;
}

/**
 * @class LifecycleManager
 * @description A utility class to aggregate and manage cleanup functions. It guarantees all registered subscriptions are cleanly unsubscribed when destroy() is called, ensuring deterministic resource release without cascading errors, adhering to a bounded pipeline failure tolerance strategy.
 */
export class LifecycleManager {
  private subscriptions: SubscriptionTeardown[] = [];

  /**
   * Registers a subscription for future cleanup. Pre-validates the contract strictly using type guards.
   * @param sub The subscription object conforming to SubscriptionTeardown.
   * @throws {TypeError} If the provided object does not conform to the contract.
   */
  public register(sub: SubscriptionTeardown): void {
    if (typeof sub !== 'object' || sub === null || typeof sub.unsubscribe !== 'function') {
      throw new TypeError("LifecycleManager Error: Attempted to register an invalid SubscriptionTeardown object. Must be an object implementing unsubscribe: () => void");
    }
    this.subscriptions.push(sub);
  }

  /**
   * Executes the teardown process for all registered subscriptions.
   * Critical: Iterates over a snapshot of the list to ensure stability while clearing the active internal state.
   * Catches exceptions locally to guarantee maximum teardown execution (non-blocking failure mode), consistent with high-reliability infrastructure design.
   * Note: Since unsubscribe is synchronous, iteration over a snapshot combined with internal try/catch ensures maximum fault tolerance without blocking execution.
   */
  public destroy(): void {
    if (this.subscriptions.length === 0) {
      return;
    }

    // Snapshot list for safe iteration and concurrent state reset
    const subscriptionsToCleanup = [...this.subscriptions];
    // Reset state immediately to prevent subsequent registrations from attempting cleanup post-destroy
    this.subscriptions = [];

    // Process teardown with error isolation (CRITICAL HARDENING)
    subscriptionsToCleanup.forEach((sub, index) => {
      try {
        sub.unsubscribe();
      } catch (error) {
        // Structured error reporting for auditability without blocking teardown.
        console.error(`LifecycleManager Teardown Error [Index ${index}]: Failed to unsubscribe. Maintaining non-blocking execution.`, { error: (error as Error).message, component: 'LifecycleManager' });
      }
    });
  }
}