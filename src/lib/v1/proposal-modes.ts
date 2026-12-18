/**
 * Defines and selects the deterministic evolutionary ProposalMode for code refinement cycles.
 * This module ensures controlled, non-micro-churning exploration across architectural vectors
 * (repair, maintenance, novelty, graft) driven by the operational HallucinationRegime.
 * Siphoned from portfolio patterns (EMG, Code-enhancer) to ensure controlled, high-signal mutation.
 */

import { getHallucinationRegime, type HallucinationRegime } from './temperature';

export type ProposalMode = 'repair' | 'maintenance' | 'removal' | 'novelty' | 'graft';

const REGIME_MODE_ROTATION: Record<HallucinationRegime, readonly ProposalMode[]> = {
  CONSERVATIVE: ['repair', 'maintenance'],
  ADAPTIVE: ['repair', 'maintenance', 'removal', 'graft'],
  CHAOTIC: ['novelty', 'graft', 'removal', 'repair'],
  OVERDRIVE: ['graft', 'novelty', 'removal', 'repair'],
};

const MODE_DIRECTIVES: Record<ProposalMode, string> = {
  repair:
    'PROPOSAL MODE [REPAIR]: Focus on concrete correctness bugs, unhandled promise/error branches, boundary checks, race conditions, or resource leaks.',
  maintenance:
    'PROPOSAL MODE [MAINTENANCE]: Improve clarity, TypeScript narrowing, cleanup of listeners/timers, and defensive validation at system boundaries without changing outward contracts.',
  removal:
    'PROPOSAL MODE [REMOVAL]: Identify dead code, redundant branches, duplicate logic, or unused state/helpers and simplify the module while preserving all exported APIs.',
  novelty:
    'PROPOSAL MODE [NOVELTY]: Introduce a fresh, non-obvious architectural improvement — e.g. cleaner state decomposition, caching, bounded concurrency, or stronger invariants.',
  graft:
    'PROPOSAL MODE [GRAFT]: Adapt a proven pattern from the portfolio / global context (circuit breakers, structured parsing, telemetry hooks, typed validators) cleanly into this module.',
};

interface ProposalOptions {
  hallucinationLevel: number; 
  rejectionCount?: number;
  cycleIndex?: number;
  explicitMode?: ProposalMode;
}

/** Evaluates the appropriate ProposalMode based on options, ensuring deterministic rotation.
 * @param options Configuration including explicit mode, cycle index, and rejection count.
 * @returns The selected ProposalMode.
 */
export function selectProposalMode(options: ProposalOptions): ProposalMode {
  if (options.explicitMode !== undefined) {
    return options.explicitMode;
  }
  const regime = getHallucinationRegime(options.hallucinationLevel);
  const rotation = REGIME_MODE_ROTATION[regime];

  // Calculate deterministic seed: CycleIndex (default 0) + RejectionCount (default 0).
  // Clamping to non-negative ensures mathematical determinism across environments.
  const combinedSeed = (options.cycleIndex ?? 0) + (options.rejectionCount ?? 0);
  const seed = Math.max(0, Math.floor(combinedSeed));

  // Select mode deterministically based on rotation length.
  return rotation[seed % rotation.length];
}

/**
 * Retrieves the specific directive string associated with a given ProposalMode.
 * @param mode The ProposalMode.
 * @returns The detailed directive string.
 */
export function getProposalModeDirective(mode: ProposalMode): string {
  return MODE_DIRECTIVES[mode];
}