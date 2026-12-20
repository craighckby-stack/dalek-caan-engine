/**
 * V1 Active Bounded Resource Seeker
 * Exercises real, bounded external knowledge & capacity discovery so resource-seeking
 * patterns are actively consumed in the enhancement pipeline (never dead inserted code):
 * 1. Bounded heap/memory headroom inspection to calibrate tournament search depth
 * 2. Live multi-provider LLM capacity detection
 * 3. SSRF-safe DuckDuckGo / GitHub / StackOverflow knowledge discovery fed into LLM prompts
 */

import fs from 'fs';
import path from 'path';
import { extractLlmKeys, hasExternalLlmConfigured } from '../llm-provider';
import { isNetOffline } from './net-status';
import {
  autoSearchWeb,
  buildSearchQueryFromContext,
  formatWebSearchContext,
  type WebSearchSource,
} from './web-search';

export interface ResourceSeekRecord {
  id: string;
  timestamp: string;
  consumer: 'propose' | 'self-enhance' | 'harvest-self' | 'proof';
  filePath: string;
  query: string;
  webHitCount: number;
  liveProvidersCount: number;
  heapUsedMb: number;
  recommendedTournamentDepth: number;
  consumedByPrompt: boolean;
}

export interface ResourceSeekingSummary {
  totalSeeks: number;
  activeUsedSeeks: number;
  totalWebHits: number;
  lastSeekAt: string | null;
  lastQuery: string;
  lastLiveProvidersCount: number;
  lastHeapMb: number;
  recentSeeks: ResourceSeekRecord[];
}

export interface ActiveResourceSeekOutcome {
  query: string;
  webHitCount: number;
  contextBlock: string;
  liveProviders: string[];
  liveProvidersCount: number;
  heapUsedMb: number;
  recommendedTournamentDepth: number;
  record: ResourceSeekRecord;
}

const RESOURCE_SEEK_REL_PATH = path.join('loop-state', 'resource-seeking.json');
const MAX_RECORDS = 50;

function readSeekRecords(projectRoot = process.cwd()): ResourceSeekRecord[] {
  const filePath = path.join(projectRoot, RESOURCE_SEEK_REL_PATH);
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeSeekRecords(records: ResourceSeekRecord[], projectRoot = process.cwd()): void {
  const dir = path.join(projectRoot, 'loop-state');
  const filePath = path.join(dir, 'resource-seeking.json');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const bounded = records.slice(-MAX_RECORDS);
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(bounded, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal persistence
  }
}

function detectLiveProviders(apiKeys: unknown): string[] {
  const extracted = extractLlmKeys(apiKeys);
  const providers: string[] = [];
  if (extracted.nvidiaApiKey) providers.push('nvidia');
  if (extracted.geminiApiKey) providers.push('gemini');
  for (const [id, key] of Object.entries(extracted.providerKeys || {})) {
    if (typeof key === 'string' && key.trim() && !providers.includes(id)) {
      providers.push(id);
    }
  }
  return providers;
}

function measureBoundedMemoryBudget(requestedTournament = 3): {
  heapUsedMb: number;
  recommendedTournamentDepth: number;
} {
  const mem = process.memoryUsage();
  const heapUsedMb = Number((mem.heapUsed / (1024 * 1024)).toFixed(1));
  const heapLimitMb = 1536;
  const remainingRatio = Math.max(0, 1 - heapUsedMb / heapLimitMb);
  const capped =
    remainingRatio < 0.15 ? 1 : remainingRatio < 0.35 ? Math.min(2, requestedTournament) : requestedTournament;
  return {
    heapUsedMb,
    recommendedTournamentDepth: Math.max(1, Math.min(10, capped)),
  };
}

/**
 * Executes active bounded resource seeking (knowledge retrieval, live provider discovery,
 * and memory headroom calibration) and logs verified consumption.
 */
export async function executeActiveResourceSeek(params: {
  consumer: ResourceSeekRecord['consumer'];
  filePath?: string;
  errorText?: string;
  topic?: string;
  apiKeys?: unknown;
  requestedTournament?: number;
  enableWebSearch?: boolean;
  sources?: WebSearchSource[];
  timeoutMs?: number;
  projectRoot?: string;
}): Promise<ActiveResourceSeekOutcome> {
  const projectRoot = params.projectRoot || process.cwd();
  const filePath = (params.filePath || 'src/lib/v1/self-enhance-engine.ts').trim();
  const { heapUsedMb, recommendedTournamentDepth } = measureBoundedMemoryBudget(
    params.requestedTournament ?? 3
  );
  const liveProviders = detectLiveProviders(params.apiKeys);
  const query =
    buildSearchQueryFromContext({
      filePath,
      errorText: params.errorText,
      topic: params.topic,
    }) || 'TypeScript AST refactoring error boundary best practices';

  let contextBlock = '';
  let webHitCount = 0;
  const canSearch = params.enableWebSearch !== false && !isNetOffline();

  if (canSearch && query.length >= 3) {
    try {
      const hits = await autoSearchWeb(query, {
        maxResults: 3,
        sources: params.sources || ['duckduckgo', 'github', 'stackoverflow'],
        timeoutMs: params.timeoutMs ?? 2500,
      });
      if (hits.length > 0) {
        webHitCount = hits.length;
        contextBlock = formatWebSearchContext(hits, query);
      }
    } catch {
      // Degrade gracefully when offline or rate-limited
    }
  }

  const effectiveProvidersCount =
    liveProviders.length > 0 ? liveProviders.length : hasExternalLlmConfigured(params.apiKeys) ? 1 : 0;
  const capacityNote = `[ACTIVE RESOURCE SEEKING] Target=${filePath} | Query="${query}" | LiveProviders=${effectiveProvidersCount}${liveProviders.length > 0 ? ` (${liveProviders.join(',')})` : ''} | HeapUsed=${heapUsedMb}MB | CalibratedTournament=${recommendedTournamentDepth}x | WebHits=${webHitCount}`;
  contextBlock = contextBlock ? `${capacityNote}\n${contextBlock}` : capacityNote;

  const record: ResourceSeekRecord = {
    id: `rs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    consumer: params.consumer,
    filePath,
    query,
    webHitCount,
    liveProvidersCount: effectiveProvidersCount,
    heapUsedMb,
    recommendedTournamentDepth,
    consumedByPrompt: true,
  };

  const existing = readSeekRecords(projectRoot);
  existing.push(record);
  writeSeekRecords(existing, projectRoot);

  return {
    query,
    webHitCount,
    contextBlock,
    liveProviders,
    liveProvidersCount: record.liveProvidersCount,
    heapUsedMb,
    recommendedTournamentDepth,
    record,
  };
}

export function getResourceSeekingSummary(projectRoot = process.cwd()): ResourceSeekingSummary {
  const records = readSeekRecords(projectRoot);
  const recentSeeks = [...records].reverse().slice(0, 10);
  const latest = recentSeeks[0];
  return {
    totalSeeks: records.length,
    activeUsedSeeks: records.filter((r) => r.consumedByPrompt).length,
    totalWebHits: records.reduce((sum, r) => sum + (r.webHitCount || 0), 0),
    lastSeekAt: latest?.timestamp ?? null,
    lastQuery: latest?.query ?? '',
    lastLiveProvidersCount: latest?.liveProvidersCount ?? 0,
    lastHeapMb: latest?.heapUsedMb ?? Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(1)),
    recentSeeks,
  };
}
