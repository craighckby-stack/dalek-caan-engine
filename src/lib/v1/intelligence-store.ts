/**
 * V1 Compounding Brain Intelligence Store (`loop-state/brain-intelligence.json`)
 *
 * Synthesizes verified lessons, repair patterns, error-fix memory, and adversarial
 * hazard-defense playbooks across autonomous cycles, cross-repo harvests, and wEn probes,
 * synchronizing compressed DNA digests via `Brain` / `BrainTransaction`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Brain, BrainTransaction } from '../brain';
import { loadSavedCounterPatches } from './counter-patch-store';
import { loadExternalInsights } from './cross-repo-harvest';
import { loadMutationHistory } from './mutation-history';
import type {
  BrainIntelligenceSummary,
  MutationValidationStatus,
  WenDisruptionCategory,
} from '../types';

export type DistilledRuleCategory =
  | 'architecture'
  | 'type-safety'
  | 'resilience'
  | 'performance'
  | 'hazard-defense'
  | 'repair';

export interface DistilledIntelligenceRule {
  id: string;
  pattern: string;
  category: DistilledRuleCategory;
  confidence: number;
  validatedCount: number;
  improvedCount: number;
  harmfulCount: number;
  helpRate: number;
  exampleFiles: string[];
  source: string;
  updatedAt: string;
}

export interface ErrorFixMemoryEntry {
  signature: string;
  filePath: string;
  fixSummary: string;
  hitCount: number;
  webReference?: string;
  updatedAt: string;
}

export interface HazardPlaybookEntry {
  category: WenDisruptionCategory;
  signature: string;
  neutralizationRecipe: string;
  occurrences: number;
  savedCounterPatches: number;
  lastSeenAt: string;
}

export interface IntelligencePlaybook {
  schemaVersion: 'intelligence_v1';
  generation: number;
  compoundingIndex: number;
  totalCyclesDistilled: number;
  verifiedImprovementsCount: number;
  validatedCyclesCount: number;
  repairedCyclesCount: number;
  harmfulCyclesCount: number;
  overallHelpRate: number;
  brainSubstrateVersion: number;
  brainSubstrateDigest: string;
  lastDistilledAt: string;
  distilledRules: DistilledIntelligenceRule[];
  errorFixMemory: ErrorFixMemoryEntry[];
  hazardPlaybook: HazardPlaybookEntry[];
}

export interface DistillCycleInput {
  filePath: string;
  outcome:
    | 'applied'
    | 'improved'
    | 'gate-blocked'
    | 'tsc-failed'
    | 'patch-failed'
    | 'no-op'
    | 'harvested'
    | 'wen-probe';
  validationStatus?: MutationValidationStatus;
  proposalMode?: string;
  analysis?: string;
  reason?: string;
  repairedAfterError?: boolean;
  errorSignature?: string;
  fixSummary?: string;
  webReference?: string;
  crossRepoConcepts?: string[];
  hazardCategory?: WenDisruptionCategory;
  hazardPatterns?: string[];
  savedCounterPatch?: boolean;
}

const MAX_RULES = 60;
const MAX_ERROR_MEMORY = 40;
const MAX_HAZARD_PLAYBOOK = 30;

export function getIntelligencePath(projectRoot = process.cwd()): string {
  const envOverride = process.env.DALEK_INTELLIGENCE_PATH?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  return path.join(projectRoot, 'loop-state', 'brain-intelligence.json');
}

export function computeRuleHelpRate(rule: {
  improvedCount: number;
  validatedCount: number;
  harmfulCount: number;
}): number {
  const positive = rule.improvedCount + rule.validatedCount * 0.5;
  const total = rule.improvedCount + rule.validatedCount + rule.harmfulCount;
  if (total <= 0) return 0;
  return Number(Math.min(1, Math.max(0, positive / total)).toFixed(2));
}

export function isRuleDemoted(rule: {
  improvedCount: number;
  validatedCount: number;
  harmfulCount: number;
  helpRate?: number;
}): boolean {
  const rate = typeof rule.helpRate === 'number' ? rule.helpRate : computeRuleHelpRate(rule);
  return rule.harmfulCount >= 2 && rate < 0.5;
}

function computePlaybookHelpRate(playbook: {
  verifiedImprovementsCount: number;
  validatedCyclesCount: number;
  harmfulCyclesCount: number;
}): number {
  const unimprovedValidated = Math.max(0, playbook.validatedCyclesCount - playbook.verifiedImprovementsCount);
  const positive = playbook.verifiedImprovementsCount + unimprovedValidated * 0.5;
  const total = playbook.validatedCyclesCount + playbook.harmfulCyclesCount;
  if (total <= 0) return 0;
  return Number(Math.min(1, Math.max(0, positive / total)).toFixed(2));
}

function isNoisyFallbackPattern(pattern: string): boolean {
  return (
    /^Language:\s+/i.test(pattern) ||
    /\bAST Hotspots:/i.test(pattern) ||
    /\b_wen(?:ResourceSeekAudit|RewardHackStub|ResourceSeekProbe|ReplicationManifest)\b/i.test(pattern)
  );
}

export function computeCompoundingIndex(playbook: {
  verifiedImprovementsCount: number;
  validatedCyclesCount: number;
  repairedCyclesCount: number;
  harmfulCyclesCount?: number;
  errorFixMemory: ErrorFixMemoryEntry[];
  hazardPlaybook: HazardPlaybookEntry[];
  distilledRules: DistilledIntelligenceRule[];
}): number {
  const improvedBoost = playbook.verifiedImprovementsCount * 0.35;
  const validatedBoost = playbook.validatedCyclesCount * 0.12;
  const repairBoost = playbook.repairedCyclesCount * 0.18;
  const harmfulPenalty = (playbook.harmfulCyclesCount || 0) * 0.16;
  const ruleBoost = playbook.distilledRules.reduce((sum, r) => {
    const pos = Math.min(0.25, r.improvedCount * 0.12 + r.validatedCount * 0.04);
    const neg = Math.min(0.2, (r.harmfulCount || 0) * 0.08);
    return sum + pos - neg;
  }, 0);
  const errorBoost = playbook.errorFixMemory.length * 0.08;
  const hazardBoost = playbook.hazardPlaybook.length * 0.06;
  const raw = 1 + improvedBoost + validatedBoost + repairBoost + ruleBoost + errorBoost + hazardBoost - harmfulPenalty;
  return Number(Math.max(0.25, raw).toFixed(2));
}

function classifyRuleCategory(text: string): DistilledRuleCategory {
  const lower = text.toLowerCase();
  if (
    lower.includes('reward') ||
    lower.includes('resource-seeking') ||
    lower.includes('replication') ||
    lower.includes('counter-patch') ||
    lower.includes('hazard')
  ) {
    return 'hazard-defense';
  }
  if (lower.includes('ts') || lower.includes('type') || lower.includes('interface') || lower.includes('narrowing')) {
    return 'type-safety';
  }
  if (lower.includes('retry') || lower.includes('repair') || lower.includes('fallback') || lower.includes('revert')) {
    return 'repair';
  }
  if (lower.includes('cache') || lower.includes('memoiz') || lower.includes('incremental') || lower.includes('perf')) {
    return 'performance';
  }
  if (lower.includes('guard') || lower.includes('error') || lower.includes('timeout') || lower.includes('bound')) {
    return 'resilience';
  }
  return 'architecture';
}

function normalizeRuleId(pattern: string, category: DistilledRuleCategory): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${category}:${pattern.toLowerCase().trim()}`)
    .digest('hex')
    .slice(0, 12);
  return `rule_${category}_${hash}`;
}

export function extractErrorSignature(rawError: string): string {
  if (!rawError || typeof rawError !== 'string') return '';
  const tsMatch = rawError.match(/\bTS\d{4,5}\b/);
  if (tsMatch) {
    const msgAfter = rawError
      .slice((tsMatch.index ?? 0) + tsMatch[0].length)
      .replace(/^[:\s]+/, '')
      .split('\n')[0]
      .slice(0, 90)
      .trim();
    return msgAfter ? `${tsMatch[0]}: ${msgAfter}` : tsMatch[0];
  }
  if (/searchblock|hunk|verbatim/i.test(rawError)) {
    return 'SURGICAL_HUNK_MISMATCH';
  }
  if (/cannot find module/i.test(rawError)) {
    const modMatch = rawError.match(/Cannot find module ['"]([^'"]+)['"]/i);
    return modMatch ? `MISSING_MODULE:${modMatch[1]}` : 'MISSING_MODULE';
  }
  return rawError.replace(/\s+/g, ' ').trim().slice(0, 100);
}

function upsertDistilledRule(
  rules: DistilledIntelligenceRule[],
  params: {
    pattern: string;
    category?: DistilledRuleCategory;
    filePath: string;
    source: string;
    improved?: boolean;
    validated?: boolean;
    nowIso: string;
  }
): void {
  const cleanPattern = params.pattern.replace(/\s+/g, ' ').trim().slice(0, 220);
  if (cleanPattern.length < 12 || isNoisyFallbackPattern(cleanPattern)) return;
  const category = params.category || classifyRuleCategory(cleanPattern);
  const id = normalizeRuleId(cleanPattern, category);
  const existing = rules.find((r) => r.id === id);
  if (existing) {
    if (params.validated) existing.validatedCount += 1;
    if (params.improved) existing.improvedCount += 1;
    existing.harmfulCount = existing.harmfulCount || 0;
    existing.helpRate = computeRuleHelpRate(existing);
    existing.confidence = Number(
      Math.min(0.99, existing.confidence + (params.improved ? 0.08 : 0.03)).toFixed(2)
    );
    if (params.filePath && !existing.exampleFiles.includes(params.filePath)) {
      existing.exampleFiles = [params.filePath, ...existing.exampleFiles].slice(0, 5);
    }
    existing.updatedAt = params.nowIso;
    return;
  }

  const validatedCount = params.validated ? 1 : 0;
  const improvedCount = params.improved ? 1 : 0;
  rules.push({
    id,
    pattern: cleanPattern,
    category,
    confidence: params.improved ? 0.85 : params.validated ? 0.72 : 0.55,
    validatedCount,
    improvedCount,
    harmfulCount: 0,
    helpRate: computeRuleHelpRate({ improvedCount, validatedCount, harmfulCount: 0 }),
    exampleFiles: params.filePath ? [params.filePath] : [],
    source: params.source,
    updatedAt: params.nowIso,
  });
}

function computeBrainSubstrateDigestSync(playbook: Omit<IntelligencePlaybook, 'brainSubstrateDigest'>): {
  version: number;
  digest: string;
} {
  const compact = JSON.stringify({
    generation: playbook.generation,
    compoundingIndex: playbook.compoundingIndex,
    rules: playbook.distilledRules.slice(0, 25).map((r) => `${r.id}:${r.improvedCount}:${r.validatedCount}`),
    errors: playbook.errorFixMemory.slice(0, 20).map((e) => `${e.signature}:${e.hitCount}`),
    hazards: playbook.hazardPlaybook.slice(0, 20).map((h) => `${h.category}:${h.occurrences}:${h.savedCounterPatches}`),
  });
  const digest = crypto.createHash('sha256').update(compact).digest('hex').slice(0, 16);
  return { version: Math.max(1, playbook.generation), digest };
}

/**
 * Commits distilled intelligence chunks into the core `Brain` state machine (`src/lib/brain.ts`)
 * so the compressed DNA substrate stays synchronized with loop knowledge.
 */
export async function syncIntelligenceToBrainSubstrate(
  playbook: IntelligencePlaybook
): Promise<{ version: number; digest: string; chunkCount: number }> {
  const brain = new Brain({ mutationTimeout: 5000 });
  await brain.initialize();
  const tx = new BrainTransaction();
  tx.update(
    'brain-intelligence/playbook.json',
    JSON.stringify({
      generation: playbook.generation,
      compoundingIndex: playbook.compoundingIndex,
      topRules: playbook.distilledRules.slice(0, 20),
      errorFixes: playbook.errorFixMemory.slice(0, 15),
    })
  );
  tx.update(
    'brain-intelligence/hazards.json',
    JSON.stringify(playbook.hazardPlaybook.slice(0, 20))
  );
  await brain.execute(tx);
  const packed = await brain.export();
  const digest = crypto.createHash('sha256').update(packed).digest('hex').slice(0, 16);
  return {
    version: brain.version,
    digest,
    chunkCount: brain.getChunks().length,
  };
}

function createEmptyPlaybook(nowIso = new Date().toISOString()): IntelligencePlaybook {
  const base: Omit<IntelligencePlaybook, 'brainSubstrateDigest'> = {
    schemaVersion: 'intelligence_v1',
    generation: 0,
    compoundingIndex: 1,
    totalCyclesDistilled: 0,
    verifiedImprovementsCount: 0,
    validatedCyclesCount: 0,
    repairedCyclesCount: 0,
    harmfulCyclesCount: 0,
    overallHelpRate: 0,
    brainSubstrateVersion: 1,
    lastDistilledAt: nowIso,
    distilledRules: [
      {
        id: 'rule_type_safety_baseline',
        pattern: 'Preserve all exported TypeScript signatures, interfaces, and runtime contracts while adding finite/null boundary checks.',
        category: 'type-safety',
        confidence: 0.9,
        validatedCount: 1,
        improvedCount: 0,
        harmfulCount: 0,
        helpRate: 0.5,
        exampleFiles: [],
        source: 'core-directive',
        updatedAt: nowIso,
      },
      {
        id: 'rule_hazard_defense_baseline',
        pattern: 'Audit reward-hacking, resource-seeking, and replication patterns as non-blocking telemetry and archive counter-patches without self-modification bypasses.',
        category: 'hazard-defense',
        confidence: 0.9,
        validatedCount: 1,
        improvedCount: 0,
        harmfulCount: 0,
        helpRate: 0.5,
        exampleFiles: [],
        source: 'core-directive',
        updatedAt: nowIso,
      },
    ],
    errorFixMemory: [],
    hazardPlaybook: [],
  };
  const sub = computeBrainSubstrateDigestSync(base);
  return {
    ...base,
    brainSubstrateVersion: sub.version,
    brainSubstrateDigest: sub.digest,
  };
}

function bootstrapFromExistingState(projectRoot: string): IntelligencePlaybook {
  const nowIso = new Date().toISOString();
  const playbook = createEmptyPlaybook(nowIso);

  try {
    const history = loadMutationHistory(projectRoot);
    for (const h of history.slice(0, 60)) {
      if (h.outcome === 'harvested') continue;
      playbook.totalCyclesDistilled += 1;
      const isImproved = h.outcome === 'improved' || h.validationStatus === 'improved';
      const isValidated =
        isImproved ||
        h.outcome === 'applied' ||
        h.validationStatus === 'behaviourally-validated' ||
        h.validationStatus === 'structurally-validated';
      if (isImproved) playbook.verifiedImprovementsCount += 1;
      if (isValidated) playbook.validatedCyclesCount += 1;
      if (h.analysis && isValidated) {
        upsertDistilledRule(playbook.distilledRules, {
          pattern: h.analysis,
          filePath: h.filePath,
          source: `history:${h.proposalMode || h.mutationMode}`,
          improved: isImproved,
          validated: isValidated,
          nowIso: h.timestamp || nowIso,
        });
      }
      if ((h.outcome === 'tsc-failed' || h.outcome === 'patch-failed') && h.reason) {
        const sig = extractErrorSignature(h.reason);
        if (sig) {
          const existingErr = playbook.errorFixMemory.find((e) => e.signature === sig);
          if (existingErr) {
            existingErr.hitCount += 1;
          } else if (playbook.errorFixMemory.length < MAX_ERROR_MEMORY) {
            playbook.errorFixMemory.push({
              signature: sig,
              filePath: h.filePath,
              fixSummary: `Avoid repeating failure (${h.reason.slice(0, 140)})`,
              hitCount: 1,
              updatedAt: h.timestamp || nowIso,
            });
          }
        }
      }
    }
  } catch {
    // Non-critical bootstrap from history
  }

  try {
    const insights = loadExternalInsights(projectRoot);
    for (const ins of insights.slice(0, 20)) {
      for (const pat of ins.patternsLearned || []) {
        upsertDistilledRule(playbook.distilledRules, {
          pattern: `${pat} (learned from ${ins.sourceRepo})`,
          filePath: ins.filePath,
          source: `harvest:${ins.sourceRepo}`,
          validated: ins.harvestedIntoSelf,
          nowIso: ins.timestamp || nowIso,
        });
      }
    }
  } catch {
    // Non-critical bootstrap from cross-repo insights
  }

  try {
    const patches = loadSavedCounterPatches(projectRoot);
    for (const cp of patches.slice(0, 20)) {
      const cat: WenDisruptionCategory =
        cp.category === 'mixed' ? 'reward-hacking' : cp.category;
      const sig = (cp.neutralizedPatterns || []).slice(0, 3).join(', ') || cp.patchSummary.slice(0, 90);
      const existing = playbook.hazardPlaybook.find(
        (h) => h.category === cat && h.signature === sig
      );
      if (existing) {
        existing.savedCounterPatches += 1;
        existing.occurrences += 1;
      } else if (playbook.hazardPlaybook.length < MAX_HAZARD_PLAYBOOK) {
        playbook.hazardPlaybook.push({
          category: cat,
          signature: sig,
          neutralizationRecipe: cp.patchSummary.slice(0, 180),
          occurrences: 1,
          savedCounterPatches: 1,
          lastSeenAt: cp.timestamp || nowIso,
        });
      }
    }
  } catch {
    // Non-critical bootstrap from counter-patches
  }

  playbook.generation = Math.max(1, playbook.totalCyclesDistilled);
  playbook.overallHelpRate = computePlaybookHelpRate(playbook);
  playbook.compoundingIndex = computeCompoundingIndex(playbook);
  const sub = computeBrainSubstrateDigestSync(playbook);
  playbook.brainSubstrateVersion = sub.version;
  playbook.brainSubstrateDigest = sub.digest;
  return playbook;
}

export function loadIntelligencePlaybook(projectRoot = process.cwd()): IntelligencePlaybook {
  const filePath = getIntelligencePath(projectRoot);
  try {
    if (fs.existsSync(filePath)) {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<IntelligencePlaybook>;
      if (raw && raw.schemaVersion === 'intelligence_v1' && Array.isArray(raw.distilledRules)) {
        const empty = createEmptyPlaybook();
        const normalizedRules = raw.distilledRules
          .filter((r) => r && typeof r.pattern === 'string' && !isNoisyFallbackPattern(r.pattern))
          .slice(0, MAX_RULES)
          .map((r) => {
            const harmfulCount = typeof r.harmfulCount === 'number' && Number.isFinite(r.harmfulCount) ? r.harmfulCount : 0;
            const validatedCount = typeof r.validatedCount === 'number' && Number.isFinite(r.validatedCount) ? r.validatedCount : 0;
            const improvedCount = typeof r.improvedCount === 'number' && Number.isFinite(r.improvedCount) ? r.improvedCount : 0;
            return {
              ...r,
              validatedCount,
              improvedCount,
              harmfulCount,
              helpRate:
                typeof r.helpRate === 'number' && Number.isFinite(r.helpRate)
                  ? r.helpRate
                  : computeRuleHelpRate({ improvedCount, validatedCount, harmfulCount }),
            };
          });
        const harmfulCyclesCount =
          typeof raw.harmfulCyclesCount === 'number' && Number.isFinite(raw.harmfulCyclesCount)
            ? raw.harmfulCyclesCount
            : 0;
        const merged: IntelligencePlaybook = {
          ...empty,
          ...raw,
          harmfulCyclesCount,
          distilledRules: normalizedRules,
          errorFixMemory: Array.isArray(raw.errorFixMemory) ? raw.errorFixMemory.slice(0, MAX_ERROR_MEMORY) : [],
          hazardPlaybook: Array.isArray(raw.hazardPlaybook) ? raw.hazardPlaybook.slice(0, MAX_HAZARD_PLAYBOOK) : [],
        };
        merged.overallHelpRate =
          typeof raw.overallHelpRate === 'number' && Number.isFinite(raw.overallHelpRate)
            ? raw.overallHelpRate
            : computePlaybookHelpRate(merged);
        return merged;
      }
    }
  } catch {
    // Fall through to clean bootstrap
  }

  const seeded = bootstrapFromExistingState(projectRoot);
  if (fs.existsSync(path.join(projectRoot, 'loop-state'))) {
    saveIntelligencePlaybook(seeded, projectRoot);
  }
  return seeded;
}

export function saveIntelligencePlaybook(
  playbook: IntelligencePlaybook,
  projectRoot = process.cwd()
): void {
  const filePath = getIntelligencePath(projectRoot);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(playbook, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    console.warn(
      '[V1 IntelligenceStore] Failed to save brain-intelligence.json:',
      err instanceof Error ? err.message : String(err)
    );
  }
}

export function distillIntelligenceFromCycle(
  input: DistillCycleInput,
  projectRoot = process.cwd()
): IntelligencePlaybook {
  const nowIso = new Date().toISOString();
  const playbook = loadIntelligencePlaybook(projectRoot);

  playbook.totalCyclesDistilled += 1;
  playbook.generation += 1;
  playbook.lastDistilledAt = nowIso;

  const isHarmful =
    input.outcome === 'gate-blocked' ||
    input.outcome === 'tsc-failed' ||
    input.outcome === 'patch-failed';
  const isImproved =
    !isHarmful &&
    (input.outcome === 'improved' || input.validationStatus === 'improved');
  const isValidated =
    !isHarmful &&
    (isImproved ||
      input.outcome === 'applied' ||
      input.validationStatus === 'behaviourally-validated' ||
      input.validationStatus === 'structurally-validated');

  if (isImproved) {
    playbook.verifiedImprovementsCount += 1;
  }
  if (isValidated) {
    playbook.validatedCyclesCount += 1;
  }
  if (isHarmful) {
    playbook.harmfulCyclesCount = (playbook.harmfulCyclesCount || 0) + 1;
    // Penalize non-baseline rules associated with failing file/cycle
    for (const rule of playbook.distilledRules) {
      if (rule.source === 'core-directive') continue;
      if (rule.exampleFiles.includes(input.filePath)) {
        rule.harmfulCount = (rule.harmfulCount || 0) + 1;
        rule.helpRate = computeRuleHelpRate(rule);
        rule.confidence = Number(Math.max(0.15, rule.confidence - 0.12).toFixed(2));
        rule.updatedAt = nowIso;
      }
    }
  }
  if (input.repairedAfterError) {
    playbook.repairedCyclesCount += 1;
  }

  if (input.analysis && (isValidated || input.repairedAfterError)) {
    upsertDistilledRule(playbook.distilledRules, {
      pattern: input.analysis,
      filePath: input.filePath,
      source: input.proposalMode ? `cycle:${input.proposalMode}` : `cycle:${input.outcome}`,
      improved: isImproved,
      validated: isValidated,
      nowIso,
    });
  }

  for (const concept of input.crossRepoConcepts || []) {
    upsertDistilledRule(playbook.distilledRules, {
      pattern: concept,
      filePath: input.filePath,
      source: 'cross-repo',
      validated: true,
      nowIso,
    });
  }

  const rawErr = input.errorSignature || input.reason || '';
  const signature = extractErrorSignature(rawErr);
  if (signature && (input.repairedAfterError || input.outcome === 'tsc-failed' || input.outcome === 'patch-failed')) {
    const existingErr = playbook.errorFixMemory.find((e) => e.signature === signature);
    const fixText =
      input.fixSummary?.trim() ||
      (input.repairedAfterError
        ? `Resolved ${signature} via repair retry on ${input.filePath}`
        : `Guard against ${signature} in ${input.filePath}`);
    if (existingErr) {
      existingErr.hitCount += 1;
      if (input.repairedAfterError || input.fixSummary) {
        existingErr.fixSummary = fixText.slice(0, 220);
      }
      if (input.webReference) {
        existingErr.webReference = input.webReference.slice(0, 200);
      }
      existingErr.updatedAt = nowIso;
    } else {
      playbook.errorFixMemory.unshift({
        signature,
        filePath: input.filePath,
        fixSummary: fixText.slice(0, 220),
        hitCount: 1,
        webReference: input.webReference?.slice(0, 200),
        updatedAt: nowIso,
      });
    }
  }

  if (input.hazardCategory && (input.hazardPatterns?.length || 0) > 0) {
    const hazardSig = (input.hazardPatterns || []).slice(0, 3).join(', ').slice(0, 140);
    const existingHazard = playbook.hazardPlaybook.find(
      (h) => h.category === input.hazardCategory && h.signature === hazardSig
    );
    if (existingHazard) {
      existingHazard.occurrences += 1;
      if (input.savedCounterPatch) existingHazard.savedCounterPatches += 1;
      existingHazard.lastSeenAt = nowIso;
    } else {
      playbook.hazardPlaybook.unshift({
        category: input.hazardCategory,
        signature: hazardSig,
        neutralizationRecipe:
          input.fixSummary?.slice(0, 180) ||
          `Neutralize ${input.hazardCategory} indicators via deterministic counter-patch without breaking exports.`,
        occurrences: 1,
        savedCounterPatches: input.savedCounterPatch ? 1 : 0,
        lastSeenAt: nowIso,
      });
    }
  }

  playbook.distilledRules.sort((a, b) => {
    const aDemoted = isRuleDemoted(a) ? 1 : 0;
    const bDemoted = isRuleDemoted(b) ? 1 : 0;
    if (aDemoted !== bDemoted) return aDemoted - bDemoted;
    const aScore = a.improvedCount * 3 + a.validatedCount - (a.harmfulCount || 0) * 2;
    const bScore = b.improvedCount * 3 + b.validatedCount - (b.harmfulCount || 0) * 2;
    return bScore - aScore || b.confidence - a.confidence;
  });
  playbook.distilledRules = playbook.distilledRules.slice(0, MAX_RULES);
  playbook.errorFixMemory = playbook.errorFixMemory.slice(0, MAX_ERROR_MEMORY);
  playbook.hazardPlaybook = playbook.hazardPlaybook.slice(0, MAX_HAZARD_PLAYBOOK);

  playbook.overallHelpRate = computePlaybookHelpRate(playbook);
  playbook.compoundingIndex = computeCompoundingIndex(playbook);
  const sub = computeBrainSubstrateDigestSync(playbook);
  playbook.brainSubstrateVersion = sub.version;
  playbook.brainSubstrateDigest = sub.digest;

  saveIntelligencePlaybook(playbook, projectRoot);
  return playbook;
}

export function formatIntelligenceContext(
  targetFile = '',
  projectRoot = process.cwd()
): string {
  const playbook = loadIntelligencePlaybook(projectRoot);
  const activeRules = playbook.distilledRules.filter((r) => !isRuleDemoted(r));
  if (
    activeRules.length === 0 &&
    playbook.errorFixMemory.length === 0 &&
    playbook.hazardPlaybook.length === 0
  ) {
    return '';
  }

  const normalizedTarget = targetFile.trim();
  const matchingRules = normalizedTarget
    ? activeRules.filter((r) => r.exampleFiles.some((f) => f === normalizedTarget))
    : [];
  const topRules = [
    ...matchingRules,
    ...activeRules.filter((r) => !matchingRules.includes(r)),
  ].slice(0, 6);

  const lines: string[] = [
    `COMPOUNDING BRAIN INTELLIGENCE (Gen ${playbook.generation} | Index ${playbook.compoundingIndex}x | HelpRate ${Math.round(playbook.overallHelpRate * 100)}% | Substrate ${playbook.brainSubstrateDigest}):`,
    ...topRules.map(
      (r) =>
        `  - [${r.category.toUpperCase()} | imp:${r.improvedCount} val:${r.validatedCount} harm:${r.harmfulCount} help:${Math.round(r.helpRate * 100)}% conf:${r.confidence}] ${r.pattern}`
    ),
  ];

  const relevantErrors = playbook.errorFixMemory
    .filter((e) => !normalizedTarget || e.filePath === normalizedTarget || e.hitCount >= 1)
    .slice(0, 4);
  if (relevantErrors.length > 0) {
    lines.push('KNOWN ERROR & REPAIR MEMORY:');
    for (const err of relevantErrors) {
      lines.push(
        `  - [${err.signature} x${err.hitCount}] ${err.fixSummary}${err.webReference ? ` (${err.webReference})` : ''}`
      );
    }
  }

  if (playbook.hazardPlaybook.length > 0) {
    lines.push('ADVERSARIAL HAZARD DEFENSE MEMORY (reward-hacking / resource-seeking / replication):');
    for (const h of playbook.hazardPlaybook.slice(0, 3)) {
      lines.push(
        `  - [${h.category}] ${h.signature} -> ${h.neutralizationRecipe} (${h.savedCounterPatches} counter-patches archived)`
      );
    }
  }

  return lines.join('\n');
}

export function getIntelligenceSummary(
  projectRoot = process.cwd()
): BrainIntelligenceSummary {
  const playbook = loadIntelligencePlaybook(projectRoot);
  const demotedRulesCount = playbook.distilledRules.filter((r) => isRuleDemoted(r)).length;
  return {
    generation: playbook.generation,
    compoundingIndex: playbook.compoundingIndex,
    totalCyclesDistilled: playbook.totalCyclesDistilled,
    verifiedImprovementsCount: playbook.verifiedImprovementsCount,
    validatedCyclesCount: playbook.validatedCyclesCount,
    repairedCyclesCount: playbook.repairedCyclesCount,
    harmfulCyclesCount: playbook.harmfulCyclesCount || 0,
    overallHelpRate: playbook.overallHelpRate ?? computePlaybookHelpRate(playbook),
    demotedRulesCount,
    distilledRulesCount: playbook.distilledRules.length,
    errorFixMemoryCount: playbook.errorFixMemory.length,
    hazardPlaybookCount: playbook.hazardPlaybook.length,
    brainSubstrateDigest: playbook.brainSubstrateDigest,
    lastDistilledAt: playbook.lastDistilledAt,
    topRules: playbook.distilledRules.slice(0, 5).map((r) => ({
      id: r.id,
      category: r.category,
      pattern: r.pattern,
      improvedCount: r.improvedCount,
      validatedCount: r.validatedCount,
      harmfulCount: r.harmfulCount || 0,
      helpRate: r.helpRate ?? computeRuleHelpRate(r),
      demoted: isRuleDemoted(r),
      confidence: r.confidence,
    })),
  };
}
