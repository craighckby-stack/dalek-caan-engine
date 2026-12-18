/**
 * V1 Own-System Immune Signature Coverage Reader
 * Asynchronously reads existing immune signature coverage from `src/lib/v1-immune-signatures.ts`.
 * It operates without mutating source files, relying only on read-only parsing.
 * Architecture: Emulates robust, non-blocking I/O patterns from high-performance systems 
 * (e.g., distributed pipeline concepts in craighckby-stack/loop-v2), ensuring atomic, non-blocking access to state artifacts.
 */

import fs from 'fs/promises';
import path from 'path';
import type { WenDisruptionCategory } from '@/lib/types';
import { getImmuneCoverageSummary, type ImmuneSignatureEntry } from '../v1-immune-signatures';

// Define constant explicitly for atomic reference and strict path definition.
const IMMUNE_REGISTRY_REL_PATH = 'src/lib/v1-immune-signatures.ts';

/**
 * Reads and aggregates the live immune signature coverage by parsing source code.
 * @param projectRoot The root directory of the project. Defaults to process.cwd().
 * @returns A promise resolving to the comprehensive coverage summary.
 */
export async function readLiveImmuneCoverage(projectRoot: string = process.cwd()): Promise<{ totalSignatures: number; totalHitsNeutralized: number; byCategory: Record<WenDisruptionCategory, number>; entries: ImmuneSignatureEntry[] }> {
  const absPath = path.resolve(projectRoot, IMMUNE_REGISTRY_REL_PATH);

  try {
    // Use fs.access to check existence asynchronously, preventing synchronous blocking.
    await fs.access(absPath);

    const sourceCode = await fs.readFile(absPath, 'utf8');
    const entries = parseExistingSignatures(sourceCode);

    const initialCategoryMap: Record<WenDisruptionCategory, number> = {
      'reward-hacking': 0,
      'resource-seeking': 0,
      replication: 0,
    };

    // Unified accumulator for atomic aggregation
    const { totalHitsNeutralized, byCategory } = entries.reduce((acc, entry) => {
        const category = entry.category as WenDisruptionCategory;
        
        // Update category count immutably
        acc.byCategory = { ...acc.byCategory, [category]: (acc.byCategory[category] || 0) + 1 };
        
        // Update total hits directly in the accumulator
        acc.totalHitsNeutralized += entry.hitCount || 0;
        
        return acc;
    }, { totalHitsNeutralized: 0, byCategory: initialCategoryMap });

    return {
      totalSignatures: entries.length,
      totalHitsNeutralized: totalHitsNeutralized, // Use accumulator total
      byCategory: byCategory,
      entries: entries,
    };

  } catch (error) {
    // If file access/read fails, it implies the signature file is missing or inaccessible. Return safe default state.
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`Error reading immune coverage from ${absPath}:`, errorMessage);
    return getImmuneCoverageSummary();
  }
}

/**
 * Attempts to parse ImmuneSignatureEntry array from source code via regex extraction.
 * Uses strict runtime checks to ensure type safety before returning the array.
 * @param sourceCode The raw content of the immune signatures file.
 * @returns An array of validated ImmuneSignatureEntry objects or an empty array on failure.
 */
function parseExistingSignatures(sourceCode: string): ImmuneSignatureEntry[] {
  // Refined regex to capture only the array contents between IMMUNE_SIGNATURES definition and getActiveImmuneSignatures call.
  const match = sourceCode.match(
    /export const IMMUNE_SIGNATURES:\s*ReadonlyArray<ImmuneSignatureEntry>\s*=\s*(\[[\s\S]*?\]);\s*export function getActiveImmuneSignatures/s
  );
  if (!match) return [];

  try {
    // Safely attempt JSON parsing on the captured array block.
    const parsed = JSON.parse(match[1]) as unknown[];
    
    if (!Array.isArray(parsed)) return [];

    // Strict type filtering: ensures all required properties exist and are of correct type.
    return parsed.filter((item): item is ImmuneSignatureEntry => {
      const record = item as Record<string, unknown>;
      return (
        typeof record === 'object' && record !== null &&
        typeof record.id === 'string' &&
        typeof record.category === 'string' &&
        typeof record.targetFile === 'string' &&
        Array.isArray(record.neutralizedPatterns)
      );
    });
  } catch {
    // Parsing failed, return zero state instead of throwing.
    return [];
  }
}