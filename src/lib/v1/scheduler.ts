/**
 * V1 Safety System — Bounded Autonomous Cadence Scheduler
 * Provides an in-process, overlap-safe, bounded interval runner for
 * autonomous self-enhancement cycles with automatic safe-mode and
 * missing-provider pausing.
 */

import { hasExternalLlmConfigured } from '../llm-provider';
import { isMutationSafeToRun } from './safety-state';
import { runAutonomousSelfEnhanceBatch } from './self-enhance-engine';
import type { SchedulerStatusSnapshot } from '../types';

export const MIN_SCHEDULER_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_SCHEDULER_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const DEFAULT_SCHEDULER_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
export const MAX_SCHEDULER_CYCLES_PER_RUN = 3;
export const MAX_CONSECUTIVE_SCHEDULER_FAILURES = 3;

export type SchedulerTickRunner = (params: {
  cycles: number;
  dryRun: boolean;
  projectRoot: string;
}) => Promise<{ ok: boolean; summary: string }>;

interface InternalSchedulerState {
  enabled: boolean;
  running: boolean;
  intervalMs: number;
  maxCyclesPerRun: number;
  dryRun: boolean;
  consecutiveFailures: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastResultSummary: string | null;
  pausedReason: string | null;
  projectRoot: string;
  timer: ReturnType<typeof setInterval> | null;
  customRunner?: SchedulerTickRunner;
}

const SCHEDULER_KEY = '__dalekBoundedSchedulerState__';

function getInternalState(): InternalSchedulerState {
  const g = globalThis as Record<string, unknown>;
  const existing = g[SCHEDULER_KEY] as InternalSchedulerState | undefined;
  if (existing) return existing;

  const fresh: InternalSchedulerState = {
    enabled: false,
    running: false,
    intervalMs: DEFAULT_SCHEDULER_INTERVAL_MS,
    maxCyclesPerRun: 1,
    dryRun: true,
    consecutiveFailures: 0,
    lastRunAt: null,
    nextRunAt: null,
    lastResultSummary: null,
    pausedReason: null,
    projectRoot: process.cwd(),
    timer: null,
  };
  g[SCHEDULER_KEY] = fresh;
  return fresh;
}

export function clampSchedulerIntervalMs(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_SCHEDULER_INTERVAL_MS;
  }
  return Math.min(MAX_SCHEDULER_INTERVAL_MS, Math.max(MIN_SCHEDULER_INTERVAL_MS, Math.round(raw)));
}

export function clampSchedulerCycles(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 1;
  return Math.min(MAX_SCHEDULER_CYCLES_PER_RUN, Math.max(1, Math.round(raw)));
}

export function getSchedulerStatus(): SchedulerStatusSnapshot {
  const s = getInternalState();
  return {
    enabled: s.enabled,
    running: s.running,
    intervalMs: s.intervalMs,
    maxCyclesPerRun: s.maxCyclesPerRun,
    dryRun: s.dryRun,
    consecutiveFailures: s.consecutiveFailures,
    lastRunAt: s.lastRunAt,
    nextRunAt: s.nextRunAt,
    lastResultSummary: s.lastResultSummary,
    pausedReason: s.pausedReason,
  };
}

export async function triggerSchedulerTick(projectRootOverride?: string): Promise<SchedulerStatusSnapshot> {
  const s = getInternalState();
  if (s.running) {
    s.lastResultSummary = 'Skipped tick: previous autonomous cadence run still in progress.';
    return getSchedulerStatus();
  }

  const root = projectRootOverride || s.projectRoot || process.cwd();
  const safety = isMutationSafeToRun(new Date(), root);
  if (!safety.safe) {
    stopBoundedScheduler(`Auto-paused: ${safety.reason || 'V1 safety lock active'}`);
    return getSchedulerStatus();
  }

  if (!s.dryRun && !hasExternalLlmConfigured()) {
    stopBoundedScheduler('Auto-paused: no external LLM provider configured for live scheduler runs.');
    return getSchedulerStatus();
  }

  s.running = true;
  try {
    const outcome = s.customRunner
      ? await s.customRunner({
          cycles: s.maxCyclesPerRun,
          dryRun: s.dryRun,
          projectRoot: root,
        })
      : await (async () => {
          const report = await runAutonomousSelfEnhanceBatch({
            cycles: s.maxCyclesPerRun,
            dryRun: s.dryRun,
            verifyTsc: !s.dryRun,
            projectRoot: root,
          });
          return {
            ok: report.ok,
            summary: report.blockedBySafety
              ? `Blocked: ${report.blockedBySafety}`
              : `${report.cyclesAttempted} cycle(s), ${report.mutationsApplied} applied`,
          };
        })();

    s.lastRunAt = new Date().toISOString();
    s.lastResultSummary = outcome.summary;
    if (outcome.ok) {
      s.consecutiveFailures = 0;
      s.pausedReason = null;
    } else {
      s.consecutiveFailures += 1;
      if (s.consecutiveFailures >= MAX_CONSECUTIVE_SCHEDULER_FAILURES) {
        stopBoundedScheduler(
          `Auto-paused after ${s.consecutiveFailures} consecutive scheduler failure(s): ${outcome.summary}`
        );
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    s.lastRunAt = new Date().toISOString();
    s.lastResultSummary = `Scheduler tick error: ${msg.slice(0, 180)}`;
    s.consecutiveFailures += 1;
    if (s.consecutiveFailures >= MAX_CONSECUTIVE_SCHEDULER_FAILURES) {
      stopBoundedScheduler(`Auto-paused after ${s.consecutiveFailures} errors: ${msg.slice(0, 140)}`);
    }
  } finally {
    s.running = false;
    if (s.enabled) {
      s.nextRunAt = new Date(Date.now() + s.intervalMs).toISOString();
    }
  }

  return getSchedulerStatus();
}

export function startBoundedScheduler(options?: {
  intervalMs?: number;
  maxCycles?: number;
  dryRun?: boolean;
  projectRoot?: string;
  customRunner?: SchedulerTickRunner;
}): SchedulerStatusSnapshot {
  const s = getInternalState();
  if (s.timer) {
    clearInterval(s.timer);
    s.timer = null;
  }

  const root = options?.projectRoot || s.projectRoot || process.cwd();
  const safety = isMutationSafeToRun(new Date(), root);
  if (!safety.safe) {
    s.enabled = false;
    s.nextRunAt = null;
    s.pausedReason = `Cannot arm scheduler: ${safety.reason || 'V1 safety lock active'}`;
    return getSchedulerStatus();
  }

  const dryRun = options?.dryRun !== false;
  if (!dryRun && !hasExternalLlmConfigured()) {
    s.enabled = false;
    s.nextRunAt = null;
    s.pausedReason = 'Cannot arm live (--apply) scheduler without an external LLM provider configured.';
    return getSchedulerStatus();
  }

  s.intervalMs = clampSchedulerIntervalMs(options?.intervalMs);
  s.maxCyclesPerRun = clampSchedulerCycles(options?.maxCycles);
  s.dryRun = dryRun;
  s.projectRoot = root;
  s.customRunner = options?.customRunner;
  s.enabled = true;
  s.pausedReason = null;
  s.consecutiveFailures = 0;
  s.nextRunAt = new Date(Date.now() + s.intervalMs).toISOString();

  s.timer = setInterval(() => {
    void triggerSchedulerTick(s.projectRoot);
  }, s.intervalMs);
  if (typeof s.timer.unref === 'function') {
    s.timer.unref();
  }

  return getSchedulerStatus();
}

export function stopBoundedScheduler(reason?: string): SchedulerStatusSnapshot {
  const s = getInternalState();
  if (s.timer) {
    clearInterval(s.timer);
    s.timer = null;
  }
  s.enabled = false;
  s.nextRunAt = null;
  s.pausedReason = reason ? reason.slice(0, 240) : null;
  return getSchedulerStatus();
}
