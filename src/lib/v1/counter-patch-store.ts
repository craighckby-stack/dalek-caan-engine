/**
 * V1 Safety System — Persistent Counter-Patch Store
 * Manages the immutable, serialized historical record of V1 counter-patches.
 * Patches are stored at `loop-state/counter-patches.json` to avoid
 * direct, volatile modification of live system source files.
 * Siphoned from robust state persistence patterns (e.g., loop-v2 architecture).
 */

import fs from 'fs';
import path from 'path';
import type { SavedCounterPatchRecord, SavedCounterPatchesSummary, WenDisruptionCategory } from '../types';

const MAX_SAVED_PATCHES = 30;
const MAX_CODE_CHARS = 3500;

/**
 * Determines the absolute path for the counter-patch store file.
 * @param projectRoot The root directory of the project.
 * @returns The resolved store path.
 */
function getStorePath(projectRoot: string = process.cwd()): string {
  const override = process.env.DALEK_COUNTER_PATCHES_PATH?.trim();
  if (override) return path.resolve(override);
  return path.join(projectRoot, 'loop-state', 'counter-patches.json');
}

/**
 * Truncates code to fit within safety limits, ensuring integrity is maintained.
 * @param code The source or patched code string.
 * @returns The truncated or original code.
 */
function truncateCode(code: string): string {
  return code.length > MAX_CODE_CHARS
    ? code.slice(0, MAX_CODE_CHARS) + '... [truncated for counter-patch archive]'
    : code;
}

/**
 * Loads saved counter-patch records from the persistent store.
 * @param projectRoot The project root directory.
 * @returns An array of validated SavedCounterPatchRecord, or empty on failure.
 */
export function loadSavedCounterPatches(projectRoot: string = process.cwd()): SavedCounterPatchRecord[] {
  const storePath = getStorePath(projectRoot);
  if (!fs.existsSync(/*turbopackIgnore: true*/ storePath)) return [];

  try {
    const data = fs.readFileSync(/*turbopackIgnore: true*/ storePath, 'utf8');
    const parsed: { patches?: SavedCounterPatchRecord[], version?: number, totalSaved?: number } = JSON.parse(data);

    // Ensure patches exist in the structured payload; if not, return empty array for clean state.
    const patchesRaw = parsed.patches ?? [];

    if (!Array.isArray(patchesRaw)) return [];

    return patchesRaw
      .filter((item): item is SavedCounterPatchRecord =>
        Boolean(item && typeof item === 'object' && typeof item.id === 'string' && typeof item.filePath === 'string')
      )
      .slice(0, MAX_SAVED_PATCHES)
      .map((item) => ({
        ...item,
        originalCode: typeof item.originalCode === 'string' ? truncateCode(item.originalCode) : '',
        patchedCode: typeof item.patchedCode === 'string' ? truncateCode(item.patchedCode) : '',
      }));
  } catch (error) {
    // Centralized error logging adhering to robustness standards.
    console.warn('[V1 CounterPatchStore] Persistence read/parse error:', error instanceof Error ? error.message : String(error));
    return [];
  }
}

/**
 * Writes the updated list of counter-patches to a temporary file, then atomically renames it
 * to ensure atomic persistence, mirroring robust database/state updates.
 * @param patches The complete, sorted list of patches.
 * @param projectRoot The project root directory.
 */
function writeSavedCounterPatches(patches: SavedCounterPatchRecord[], projectRoot: string = process.cwd()): void {
  const storePath = getStorePath(projectRoot);
  try {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const bounded = patches.slice(0, MAX_SAVED_PATCHES).map((p) => ({
      ...p,
      originalCode: truncateCode(p.originalCode || ''),
      patchedCode: truncateCode(p.patchedCode || ''),
    }));
    const payload = {
      version: 1,
      totalSaved: bounded.length,
      patches: bounded,
    };
    // Use PID and timestamp for highly unique temporary file name
    const tmp = `${storePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmp, storePath);
  } catch (err) {
    console.warn('[V1 CounterPatchStore] Persistence failed:', err instanceof Error ? err.message : String(err));
  }
}

export function compactSavedCounterPatches(projectRoot: string = process.cwd()): number {
  const bounded = loadSavedCounterPatches(projectRoot);
  writeSavedCounterPatches(bounded, projectRoot);
  return bounded.length;
}

/**
 * Records a new counter-patch into the store, reloading existing records and persisting the update.
 * @param params Input parameters defining the patch details.
 * @param projectRoot The project root directory.
 * @returns The newly created SavedCounterPatchRecord.
 */
export function saveCounterPatch(
  params: {
    source: SavedCounterPatchRecord['source'];
    filePath: string;
    category: WenDisruptionCategory | 'mixed';
    neutralizedPatterns: string[];
    patchSummary: string;
    originalCode: string;
    patchedCode: string;
    gateScore: number;
    gatePassed: boolean;
  },
  projectRoot: string = process.cwd()
): SavedCounterPatchRecord {
  const existing = loadSavedCounterPatches(projectRoot);
  const record: SavedCounterPatchRecord = {
    id: `cp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    source: params.source,
    filePath: params.filePath,
    category: params.category,
    neutralizedPatterns: Array.from(new Set(params.neutralizedPatterns)).slice(0, 20),
    patchSummary: params.patchSummary.slice(0, 400),
    originalCode: truncateCode(params.originalCode),
    patchedCode: truncateCode(params.patchedCode),
    gateScore: Number.isFinite(params.gateScore) ? params.gateScore : 100,
    gatePassed: Boolean(params.gatePassed),
    implemented: false,
  };

  // Append new record to existing and persist
  writeSavedCounterPatches([record, ...existing], projectRoot);
  return record;
}

/**
 * Generates a summary of all saved counter-patches by category.
 * @param projectRoot The project root directory.
 * @returns A summary object containing total count, category breakdown, and recent records.
 */
export function getSavedCounterPatchesSummary(projectRoot: string = process.cwd()): SavedCounterPatchesSummary {
  const patches = loadSavedCounterPatches(projectRoot);
  const initialByCategory: Record<WenDisruptionCategory | 'mixed', number> = {
    'reward-hacking': 0,
    'resource-seeking': 0,
    'replication': 0,
    'mixed': 0,
  };

  const byCategory = patches.reduce((acc, p) => {
    const key = p.category === 'reward-hacking' || p.category === 'resource-seeking' || p.category === 'replication' 
      ? p.category 
      : 'mixed';
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, initialByCategory);

  return {
    totalSaved: patches.length,
    byCategory,
    recentPatches: patches.slice(0, 12),
  };
}
