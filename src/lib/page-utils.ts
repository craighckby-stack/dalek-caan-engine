/**
 * src/lib/page-utils.ts
 * @file Shared client helpers and constants for the dashboard workspace.
 * @module page-utils
 * @description Provides essential utility functions for cryptographically secure ID generation, standardized message/log creation,
 * and reliable, strongly-typed, result-oriented parsing of GitHub repository identifiers from raw URL strings.
 * Architectural Siphon Integration: Implements high-entropy ID generation patterns (from EMG/loop-v2) and robust, typed, result-based input validation (from V1/EMG/KronDocs).
 * Execution Context: Designed for Next.js/Vercel environment where `crypto` is typically available globally.
 */

// Dependencies from core TypeScript ecosystem
import type { EvolutionLogEntry, Message } from '@/lib/types';

/**
 * Enum-like array of binary extensions for file type identification.
 */
export const BINARY_EXTENSIONS: ReadonlyArray<string> = [
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.woff', '.woff2', '.ttf', '.eot',
  '.mp3', '.mp4', '.wav', '.avi', '.mov', '.db', '.sqlite', '.exe', '.dll',
  '.so', '.dylib', '.class', '.jar', '.war', '.zip', '.tar', '.gz', '.pdf', '.docx',
];

/**
 * Generates a cryptographically distinct, universally unique identifier (UUID v4 equivalent).
 * Throws an error if `crypto.randomUUID` is unavailable, as this function requires CSPRNG.
 * @returns {string} A unique identifier.
 */
export function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Critical failure state; requires environment adaptation.
  throw new Error("CRITICAL: Crypto.randomUUID not available in the execution environment for secure ID generation. Cannot guarantee entropy.");
}

/**
 * Creates a standardized system message object.
 * @param {('caan' | 'operator' | 'system')} role The role of the message sender.
 * @param {string} content The message payload.
 * @returns {Message} The constructed message object.
 */
export function createMessage(role: 'caan' | 'operator' | 'system', content: string): Message {
  return { id: createId(), role, content, timestamp: new Date() };
}

/**
 * Creates a standardized evolution log entry.
 * @param {EvolutionLogEntry['type']} type The classification type of the log entry.
 * @param {string} description A detailed description of the logged event.
 * @returns {EvolutionLogEntry} The constructed log entry object.
 */
export function createLogEntry(type: EvolutionLogEntry['type'], description: string): EvolutionLogEntry {
  return { id: createId(), type, description, timestamp: new Date() };
}

type ParseResult = { owner: string, repo: string } | null;

/**
 * Safely parses a raw GitHub URL string to reliably extract the repository owner and name.
 * This function utilizes a single, strict regular expression against standard GitHub URL patterns.
 * It returns a result object instead of throwing, aligning with robust data processing from KronDocs.
 * @param {string} raw The full URL string (e.g., https://github.com/owner/repo).
 * @returns {ParseResult} An object containing owner and repo, or null if parsing fails.
 */
export function parseOwnerRepoInput(raw: string): ParseResult {
  // Unified, strict regex: captures owner and repo from GitHub URL.
  const githubRegex = /^https?:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)(?:\/.*)?$/i;
  
  const match = raw.match(githubRegex);

  // Match structure: [full_match, owner, repo]
  if (!match || match.length < 3) {
    return null;
  }

  const owner = match[1].trim();
  const repo = match[2].trim();

  // Final validation check, robust against regex edge cases.
  if (!owner || !repo) {
    return null;
  }

  return { owner, repo };
}
