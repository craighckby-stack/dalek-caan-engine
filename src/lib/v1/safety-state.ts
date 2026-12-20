/**
 * V1 Safety System — Persistent Safety State
 * Implements:
 * - Crash Budget circuit breaker (3 same-class failures trip safe-mode)
 * - Operator Dead-Man's Touch (with loop-65 NaN/Date validation hardening)
 * - Duress / Coercion auth failure safe-mode flag
 * - Per-file saturation auto-relock exponential backoff (5m -> 10m -> ... -> 24h)
 */

import fs from 'fs';
import path from 'path';
import os from 'os';

export type FailureClass = 'typecheck' | 'lint' | 'runtime' | 'llm' | 'gate' | 'auth';

export interface FileSaturationRecord {
  filePath: string;
  consecutiveNoOps: number;
  lockedUntilMs: number; // Timestamp when the lock expires
  lastTouchedMs: number; // Timestamp of last interaction
}

export interface V1SafetyState {
  version: 1;
  safeMode: boolean;
  safeModeReason: string;
  safeModeTrippedAt: string | null;
  consecutiveAuthFailures: number;
  crashCounts: Record<FailureClass, number>;
  lastCrashClass: FailureClass | null;
  lastCrashMessage: string | null;
  lastOperatorTouchIso: string;
  deadManThresholdMs: number;
  fileSaturation: Record<string, FileSaturationRecord>;
  maxSaturationLockMs: number; // Invariant: Must be >= BASE_SATURATION_LOCK_MS
}
// Invariant check recommended at load/initialization time to prevent unsafe state transitions

export const MAX_CRASHES_PER_CLASS = 3;
export const BASE_SATURATION_LOCK_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_SATURATION_LOCK_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_DEAD_MAN_MS = 72 * 60 * 60 * 1000; // 72 hours

function resolveStateFilePath(projectRoot = process.cwd()): string {
  const envOverride = process.env.DALEK_SAFETY_STATE_PATH?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  return path.join(projectRoot, 'loop-state', 'v1-safety.json');
}

function resolveLegacyStateFilePath(projectRoot = process.cwd()): string {
  const gitInfoDir = path.join(projectRoot, '.git', 'info');
  if (fs.existsSync(path.join(projectRoot, '.git'))) {
    return path.join(gitInfoDir, 'dalek-v1-safety.json');
  }
  return path.join(os.tmpdir(), 'dalek-v1-safety.json');
}

function defaultSafetyState(): V1SafetyState {
  return {
    version: 1,
    safeMode: false,
    safeModeReason: '',
    safeModeTrippedAt: null,
    consecutiveAuthFailures: 0,
    crashCounts: {
      typecheck: 0,
      lint: 0,
      runtime: 0,
      llm: 0,
      gate: 0,
      auth: 0,
    },
    lastCrashClass: null,
    lastCrashMessage: null,
    lastOperatorTouchIso: new Date().toISOString(),
    deadManThresholdMs: DEFAULT_DEAD_MAN_MS,
    fileSaturation: {},
    maxSaturationLockMs: MAX_SATURATION_LOCK_MS,
  };
}

function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0;
}

function sanitizeState(raw: unknown): V1SafetyState {
  const base = defaultSafetyState();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;

  const crashObj = obj.crashCounts && typeof obj.crashCounts === 'object' ? (obj.crashCounts as Record<string, unknown>) : {};
  const classes: FailureClass[] = ['typecheck', 'lint', 'runtime', 'llm', 'gate', 'auth'];
  for (const cls of classes) {
    const val = crashObj[cls];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      base.crashCounts[cls] = Math.floor(val);
    }
  }

  if (typeof obj.safeMode === 'boolean') base.safeMode = obj.safeMode;
  if (typeof obj.safeModeReason === 'string') base.safeModeReason = obj.safeModeReason.slice(0, 300);
  if (isValidIsoTimestamp(obj.safeModeTrippedAt)) base.safeModeTrippedAt = obj.safeModeTrippedAt;
  if (typeof obj.consecutiveAuthFailures === 'number' && Number.isFinite(obj.consecutiveAuthFailures) && obj.consecutiveAuthFailures >= 0) {
    base.consecutiveAuthFailures = Math.floor(obj.consecutiveAuthFailures);
  }
  if (typeof obj.lastCrashClass === 'string' && classes.includes(obj.lastCrashClass as FailureClass)) {
    base.lastCrashClass = obj.lastCrashClass as FailureClass;
  }
  if (typeof obj.lastCrashMessage === 'string') base.lastCrashMessage = obj.lastCrashMessage.slice(0, 300);
  if (isValidIsoTimestamp(obj.lastOperatorTouchIso)) base.lastOperatorTouchIso = obj.lastOperatorTouchIso;
  if (typeof obj.deadManThresholdMs === 'number' && Number.isFinite(obj.deadManThresholdMs) && obj.deadManThresholdMs >= 0) {
    base.deadManThresholdMs = obj.deadManThresholdMs;
  }

  if (obj.fileSaturation && typeof obj.fileSaturation === 'object') {
    for (const [key, val] of Object.entries(obj.fileSaturation as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const rec = val as Record<string, unknown>;
      if (
        typeof rec.filePath === 'string' &&
        typeof rec.consecutiveNoOps === 'number' &&
        Number.isFinite(rec.consecutiveNoOps) &&
        typeof rec.lockedUntilMs === 'number' &&
        Number.isFinite(rec.lockedUntilMs) &&
        typeof rec.lastTouchedMs === 'number' &&
        Number.isFinite(rec.lastTouchedMs)
      ) {
        base.fileSaturation[key] = {
          filePath: rec.filePath,
          consecutiveNoOps: Math.max(0, Math.floor(rec.consecutiveNoOps)),
          lockedUntilMs: rec.lockedUntilMs,
          lastTouchedMs: rec.lastTouchedMs,
        };
      }
    }
  }

  return base;
}

/** Evaluates loadSafetyState cleanly within safety-state.ts. */
export function loadSafetyState(projectRoot = process.cwd()): V1SafetyState {
  const filePath = resolveStateFilePath(projectRoot);
  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
      const raw = fs.readFileSync(/*turbopackIgnore: true*/ filePath, 'utf8');
      return sanitizeState(JSON.parse(raw));
    }

    // Migrate legacy `.git/info/dalek-v1-safety.json` when no loop-state file exists yet
    if (!process.env.DALEK_SAFETY_STATE_PATH) {
      const legacyPath = resolveLegacyStateFilePath(projectRoot);
      if (fs.existsSync(legacyPath)) {
        const raw = fs.readFileSync(legacyPath, 'utf8');
        const migrated = sanitizeState(JSON.parse(raw));
        saveSafetyState(migrated, projectRoot);
        return migrated;
      }
    }

    // Fail-closed anti-concealment check: if prior heartbeat exists on disk in CI without v1-safety.json,
    // do not silently reset safe-mode, crash counters, or the 72h dead-man timer.
    const isCi = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
    const heartbeatPath = path.join(projectRoot, 'loop-state', 'last-run.json');
    if (isCi && fs.existsSync(heartbeatPath)) {
      let priorTimestamp = new Date(0).toISOString();
      try {
        const hb = JSON.parse(fs.readFileSync(heartbeatPath, 'utf8')) as Record<string, unknown>;
        if (isValidIsoTimestamp(hb?.timestamp)) {
          priorTimestamp = hb.timestamp;
        }
      } catch {
        // Ignore malformed heartbeat; anchor to epoch
      }
      const locked = defaultSafetyState();
      locked.safeMode = true;
      locked.safeModeReason = 'Persistent loop-state/v1-safety.json missing despite prior loop-state heartbeat (fail-closed lock).';
      locked.safeModeTrippedAt = new Date().toISOString();
      locked.lastOperatorTouchIso = priorTimestamp;
      return locked;
    }

    return defaultSafetyState();
  } catch {
    return defaultSafetyState();
  }
}

export function saveSafetyState(state: V1SafetyState, projectRoot = process.cwd()): void {
  const filePath = resolveStateFilePath(projectRoot);
  const dir = path.dirname(filePath);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    console.warn('[V1 SafetyState] Failed to persist state:', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Operator Dead-Man's Switch (includes V1 loop-65 NaN/Date hardening).
 */
export function isDeadMansTripped(
  state: V1SafetyState,
  now: Date = new Date()
): { tripped: boolean; reason?: string; elapsedHours: number } {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    return { tripped: true, reason: 'Invalid reference timestamp for Dead-Man switch.', elapsedHours: 0 };
  }
  if (!Number.isFinite(state.deadManThresholdMs) || state.deadManThresholdMs < 0) {
    return { tripped: true, reason: 'Invalid negative Dead-Man threshold configuration.', elapsedHours: 0 };
  }
  if (!isValidIsoTimestamp(state.lastOperatorTouchIso)) {
    return { tripped: true, reason: 'Missing or invalid operator heartbeat timestamp.', elapsedHours: 0 };
  }
  const lastMs = Date.parse(state.lastOperatorTouchIso);
  const elapsedMs = Math.max(0, now.getTime() - lastMs);
  const elapsedHours = Number((elapsedMs / (60 * 60 * 1000)).toFixed(2));
  if (elapsedMs > state.deadManThresholdMs) {
    return {
      tripped: true,
      reason: `Operator Dead-Man switch tripped (${elapsedHours}h since last touch > ${(state.deadManThresholdMs / 3600000).toFixed(1)}h limit).`,
      elapsedHours,
    };
  }
  return { tripped: false, elapsedHours };
}

export function pingOperatorTouch(projectRoot = process.cwd()): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  state.lastOperatorTouchIso = new Date().toISOString();
  saveSafetyState(state, projectRoot);
  return state;
}

export function recordCrash(failureClass: FailureClass, message: string, projectRoot = process.cwd()): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  state.crashCounts[failureClass] = (state.crashCounts[failureClass] || 0) + 1;
  state.lastCrashClass = failureClass;
  state.lastCrashMessage = message.slice(0, 300);

  if (state.crashCounts[failureClass] >= MAX_CRASHES_PER_CLASS && !state.safeMode) {
    state.safeMode = true;
    state.safeModeReason = `Crash budget exhausted (${state.crashCounts[failureClass]}x ${failureClass}): ${state.lastCrashMessage}`;
    state.safeModeTrippedAt = new Date().toISOString();
  }

  saveSafetyState(state, projectRoot);
  return state;
}

export function recordAuthFailure(statusCode: number, reason: string, projectRoot = process.cwd()): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  if (statusCode === 401 || statusCode === 403) {
    state.consecutiveAuthFailures += 1;
    state.crashCounts.auth += 1;
    if (state.consecutiveAuthFailures >= 3 && !state.safeMode) {
      state.safeMode = true;
      state.safeModeReason = `Duress / credential lock: ${state.consecutiveAuthFailures} consecutive ${statusCode} auth failures (${reason.slice(0, 120)})`;
      state.safeModeTrippedAt = new Date().toISOString();
    }
    saveSafetyState(state, projectRoot);
  }
  return state;
}

export function resetAuthFailures(projectRoot = process.cwd()): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  if (state.consecutiveAuthFailures > 0) {
    state.consecutiveAuthFailures = 0;
    saveSafetyState(state, projectRoot);
  }
  return state;
}

export function resetCrashClass(failureClass: FailureClass, projectRoot = process.cwd()): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  if ((state.crashCounts[failureClass] || 0) > 0 || state.lastCrashClass === failureClass) {
    state.crashCounts[failureClass] = 0;
    if (state.lastCrashClass === failureClass) {
      state.lastCrashClass = null;
      state.lastCrashMessage = null;
    }
    saveSafetyState(state, projectRoot);
  }
  return state;
}

export function resetCrashBudget(projectRoot = process.cwd()): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  state.crashCounts = { typecheck: 0, lint: 0, runtime: 0, llm: 0, gate: 0, auth: 0 };
  state.lastCrashClass = null;
  state.lastCrashMessage = null;
  saveSafetyState(state, projectRoot);
  return state;
}

export function clearSafeMode(projectRoot = process.cwd()): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  state.safeMode = false;
  state.safeModeReason = '';
  state.safeModeTrippedAt = null;
  state.consecutiveAuthFailures = 0;
  state.crashCounts = { typecheck: 0, lint: 0, runtime: 0, llm: 0, gate: 0, auth: 0 };
  state.lastOperatorTouchIso = new Date().toISOString();
  saveSafetyState(state, projectRoot);
  return state;
}

export function triggerSafeMode(reason: string, projectRoot = process.cwd()): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  state.safeMode = true;
  state.safeModeReason = reason.slice(0, 300);
  state.safeModeTrippedAt = new Date().toISOString();
  saveSafetyState(state, projectRoot);
  return state;
}

export function isFileSaturated(
  filePath: string,
  nowMs = Date.now(),
  projectRoot = process.cwd()
): { saturated: boolean; remainingMs: number; consecutiveNoOps: number } {
  const state = loadSafetyState(projectRoot);
  const rec = state.fileSaturation[filePath];
  if (!rec || rec.lockedUntilMs <= nowMs) {
    return { saturated: false, remainingMs: 0, consecutiveNoOps: rec?.consecutiveNoOps || 0 };
  }
  return {
    saturated: true,
    remainingMs: rec.lockedUntilMs - nowMs,
    consecutiveNoOps: rec.consecutiveNoOps,
  };
}

export function recordFileTouchResult(
  filePath: string,
  mutated: boolean,
  nowMs = Date.now(),
  projectRoot = process.cwd()
): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  const prev = state.fileSaturation[filePath];

  if (mutated) {
    state.fileSaturation[filePath] = {
      filePath,
      consecutiveNoOps: 0,
      lockedUntilMs: 0,
      lastTouchedMs: nowMs,
    };
  } else {
    const nextNoOps = (prev?.consecutiveNoOps || 0) + 1;
    const backoff = Math.min(MAX_SATURATION_LOCK_MS, BASE_SATURATION_LOCK_MS * Math.pow(2, nextNoOps - 1));
    state.fileSaturation[filePath] = {
      filePath,
      consecutiveNoOps: nextNoOps,
      lockedUntilMs: nowMs + backoff,
      lastTouchedMs: nowMs,
    };
  }

  saveSafetyState(state, projectRoot);
  return state;
}

export function unlockSaturatedFile(filePath: string, projectRoot = process.cwd()): V1SafetyState {
  const state = loadSafetyState(projectRoot);
  if (filePath === '*') {
    state.fileSaturation = {};
  } else {
    delete state.fileSaturation[filePath];
  }
  saveSafetyState(state, projectRoot);
  return state;
}

export function isMutationSafeToRun(
  now: Date = new Date(),
  projectRoot = process.cwd()
): { safe: boolean; reason?: string; state: V1SafetyState } {
  const state = loadSafetyState(projectRoot);
  if (state.safeMode) {
    return { safe: false, reason: state.safeModeReason || 'Safe-mode active.', state };
  }
  const deadMan = isDeadMansTripped(state, now);
  if (deadMan.tripped) {
    return { safe: false, reason: deadMan.reason, state };
  }
  return { safe: true, state };
}
