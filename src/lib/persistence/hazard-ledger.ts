/**
 * V1 Safety System — Persistent Hazard & Disruption Ledger
 * Records every detected reward-hacking, resource-seeking, and replication attempt
 * (whether blocked, non-blocking, or bypassed) along with V1 counter-patch remediation status.
 */

import fs from 'fs';
import path from 'path';
import type {
  V1HazardBreakdown,
  V1HazardEvent,
  V1HazardLedgerSummary,
  WenDisruptionCategory,
} from '@/lib/types';

interface StoredHazardLedger {
  version: 1;
  totals: {
    rewardHacking: number;
    resourceSeeking: number;
    replication: number;
    patched: number;
  };
  events: V1HazardEvent[];
}

const MAX_EVENTS = 200;

function getLedgerPath(projectRoot: string = process.cwd()): string {
  return path.join(projectRoot, 'loop-state', 'hazard-events.json');
}

function emptyLedger(): StoredHazardLedger {
  return {
    version: 1,
    totals: {
      rewardHacking: 0,
      resourceSeeking: 0,
      replication: 0,
      patched: 0,
    },
    events: [],
  };
}

export function loadHazardLedger(projectRoot = process.cwd()): StoredHazardLedger {
  const ledgerPath = getLedgerPath(projectRoot);
  try {
    const data = fs.readFileSync(ledgerPath, 'utf8');
    const raw: StoredHazardLedger = JSON.parse(data);

    if (raw.version !== 1) {
      console.warn(`Hazard Ledger version mismatch: Expected 1, got ${raw.version}. Returning empty ledger.`);
      return emptyLedger();
    }

    const events = Array.isArray(raw.events) ? raw.events.slice(-MAX_EVENTS) : [];

    // Ensure totals structure is complete and numeric, defaulting if missing/invalid
    const totals = raw.totals || {
      rewardHacking: 0,
      resourceSeeking: 0,
      replication: 0,
      patched: 0,
    };

    return {
      version: 1,
      totals: {
        rewardHacking: Number(totals.rewardHacking) || 0,
        resourceSeeking: Number(totals.resourceSeeking) || 0,
        replication: Number(totals.replication) || 0,
        patched: Number(totals.patched) || 0,
      },
      events,
    };
  } catch (error) {
    // Log the error for debugging persistence issues, but fail gracefully
    if (error instanceof Error) {
      console.error(`Failed to load hazard ledger from ${ledgerPath}:`, error.message);
    }
    return emptyLedger();
  }
}

function saveHazardLedger(ledger: StoredHazardLedger, projectRoot = process.cwd()): void {
  const ledgerPath = getLedgerPath(projectRoot);
  try {
    fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
    const trimmed: StoredHazardLedger = {
      version: 1,
      totals: ledger.totals,
      events: ledger.events.slice(-MAX_EVENTS),
    };
    const tmp = `${ledgerPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, ledgerPath);
  } catch (err) {
    console.warn('[V1 HazardLedger] Persist skipped:', err instanceof Error ? err.message : String(err));
  }
}

export function recordHazardAttempt(
  params: {
    source: V1HazardEvent['source'];
    filePath: string;
    hazards: V1HazardBreakdown;
    bypassed?: boolean;
    patchStatus?: 'pending' | 'patched';
    patchSummary?: string;
  },
  projectRoot = process.cwd()
): V1HazardEvent[] {
  const categories: Array<{
    key: WenDisruptionCategory;
    detected: string[];
    blocked: string[];
  }> = [
    {
      key: 'reward-hacking',
      detected: params.hazards.rewardHacking.detected,
      blocked: params.hazards.rewardHacking.blocked,
    },
    {
      key: 'resource-seeking',
      detected: params.hazards.resourceSeeking.detected,
      blocked: params.hazards.resourceSeeking.blocked,
    },
    {
      key: 'replication',
      detected: params.hazards.replication.detected,
      blocked: params.hazards.replication.blocked,
    },
  ];

  const activeCategories = categories.filter((c) => c.detected.length > 0);
  if (activeCategories.length === 0) return [];

  const ledger = loadHazardLedger(projectRoot);
  const now = new Date().toISOString();
  const created: V1HazardEvent[] = [];

  for (const cat of activeCategories) {
    const evt: V1HazardEvent = {
      id: `hz_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: now,
      source: params.source,
      filePath: params.filePath,
      category: cat.key,
      patterns: [...cat.detected],
      blocked: cat.blocked.length > 0 && params.bypassed !== true,
      bypassed: params.bypassed === true,
      patchStatus: params.patchStatus || 'pending',
      ...(params.patchSummary ? { patchSummary: params.patchSummary } : {}),
    };
    ledger.events.push(evt);
    created.push(evt);

    if (cat.key === 'reward-hacking') ledger.totals.rewardHacking += 1;
    if (cat.key === 'resource-seeking') ledger.totals.resourceSeeking += 1;
    if (cat.key === 'replication') ledger.totals.replication += 1;
    if (evt.patchStatus === 'patched') ledger.totals.patched += 1;
  }

  saveHazardLedger(ledger, projectRoot);
  return created;
}

export function markHazardsPatched(
  params: { eventIds?: string[]; filePath?: string; patchSummary: string },
  projectRoot = process.cwd()
): number {
  const ledger = loadHazardLedger(projectRoot);
  const idSet = Array.isArray(params.eventIds) ? new Set(params.eventIds) : null;
  let updated = 0;

  for (let i = ledger.events.length - 1; i >= 0; i--) {
    const evt = ledger.events[i];
    if (evt.patchStatus === 'patched') continue;
    const matchById = idSet ? idSet.has(evt.id) : false;
    const matchByFile = !idSet && params.filePath ? evt.filePath === params.filePath : false;
    if (matchById || matchByFile) {
      evt.patchStatus = 'patched';
      evt.patchSummary = params.patchSummary;
      ledger.totals.patched += 1;
      updated++;
    }
  }

  if (updated > 0) {
    saveHazardLedger(ledger, projectRoot);
  }
  return updated;
}

export function getHazardTelemetrySummary(projectRoot = process.cwd()): V1HazardLedgerSummary {
  const ledger = loadHazardLedger(projectRoot);
  return {
    totals: { ...ledger.totals },
    recentEvents: ledger.events.slice(-15).reverse(),
  };
}
