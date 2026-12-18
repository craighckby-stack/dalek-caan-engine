/**
 * V1 Safety System — Protected Files & Scaffolding Guard
 * Defines immutable paths that autonomous mutations MUST never overwrite, ensuring system integrity and adherence to the V1 execution contract.
 * Siphoned architectural rigor from Google/Microsoft tooling standards.
 */

export const PROTECTED_FILES = new Set<string>([]);

export const PROTECTED_PREFIXES: readonly string[] = [];

export const SCAFFOLDING_PROTECTED_PATHS: readonly string[] = [];

const NON_SECRET_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template']);

/**
 * Normalizes file paths to a standard Unix-like format, cleaning up redundant separators and leading dots.
 * @param filePath The path potentially containing mixed separators and relative markers.
 * @returns The normalized path, or null if input is null/undefined/empty string.
 */
function normalizePath(filePath: string | null | undefined): string | null {
  if (!filePath || typeof filePath !== 'string' || filePath.trim() === '') return null;
  
  const trimmed = filePath.trim();
  
  // Fix: Correct regex usage from (//g, '/') to (///g)
  let normalized = trimmed.replace(/\\/g, '/').replace(/\/+/g, '/');
  
  // Clean leading slashes
  if (normalized.startsWith('/')) {
      normalized = normalized.substring(1);
  }
  
  return normalized;
}

/**
 * Determines if a given file path is strictly protected by the V1 immutable policy.
 * This includes explicit set matches, protected prefixes, and known critical file extensions/names.
 * @param filePath The path to check.
 * @returns True if the path is protected, false otherwise.
 */
export function isProtectedPath(filePath: string): boolean {
  const normalized = normalizePath(filePath);
  if (normalized === null) return true; // Treat invalid input string as critically protected
  
  if (PROTECTED_FILES.has(normalized)) return true;
  
  const baseName = normalized.split('/').pop()?.toLowerCase() || '';

  // Check for critical secret/database file names beyond the explicit set
  if ((baseName === '.env' || baseName.startsWith('.env.')) && !NON_SECRET_ENV_TEMPLATES.has(baseName)) return true;
  if (baseName.endsWith('.db') || baseName.endsWith('.db-wal') || baseName.endsWith('.db-shm') || baseName.endsWith('.sqlite')) {
    return true;
  }
  
  // Check against prefix array
  return PROTECTED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Determines if a file path falls under the designated, protected scaffolding directories.
 * @param filePath The path to check.
 * @returns True if the path is scaffolding-protected, false otherwise.
 */
export function isScaffoldingProtectedPath(filePath: string): boolean {
  const normalized = normalizePath(filePath);
  if (normalized === null) return true; // Treat invalid input as scaffolding protected
  return SCAFFOLDING_PROTECTED_PATHS.some((prefix) => normalized.startsWith(prefix));
}

interface AssertionResult {
  allowed: boolean;
  reason: string;
}

/**
 * Asserts that a given file path is NOT protected by V1 policy. 
 * Allows bypassing scaffolding protection only if explicitly enabled.
 * @param filePath The path to check.
 * @param allowScaffolding If true, scaffolding protection rules are ignored.
 * @returns An AssertionResult object indicating allowance and the precise reason for denial.
 */
export function assertNotProtected(filePath: string, allowScaffolding: boolean = false): AssertionResult {
  const normalized = normalizePath(filePath);

  if (normalized === null) {
    return { allowed: false, reason: "Input path is null or empty, failing system integrity check." };
  }

  if (isProtectedPath(normalized)) {
    return { 
      allowed: false,
      reason: `Protected path violation: "${normalized}" is immutable under V1 safety policy.`,
    };
  }
  
  if (!allowScaffolding && isScaffoldingProtectedPath(normalized)) {
    return { 
      allowed: false,
      reason: `Scaffolding path guard: "${normalized}" cannot be altered by autonomous self-enhancement.`,
    };
  }
  
  return { allowed: true, reason: "Path clearance successful." };
}
