/**
 * Shared helpers, agent personas, GitHub fetchers, and vote parsing for /api/evolution/debate.
 */

import {
  validateGithubToken,
  isValidGithubOwner,
  isValidGithubRepo,
  isValidBranchName,
  sanitizeRepoFilePath,
  encodeRepoFilePath,
  encodeBranchRef,
} from './github-validation';
import { parseLlmJsonResponse, stripThinkingTags } from './v1/surgical-patch';

export interface StructuralProposal {
  newPath: string;
  type: 'move' | 'create';
  branch?: string;
}

export interface AgentVote {
  agentId: string;
  agentName: string;
  vote: 'approve' | 'reject' | 'abstain';
  confidence: number;
  reasoning: string;
  provider: string;
  structuralProposal?: StructuralProposal | null;
}

export const VOTE_GUIDED_JSON: Record<string, unknown> = {
  type: 'object',
  properties: {
    vote: { type: 'string', enum: ['approve', 'reject', 'abstain'] },
    confidence: { type: 'number' },
    reasoning: { type: 'string' },
    structuralProposal: {
      type: 'object',
      properties: {
        newPath: { type: 'string' },
        type: { type: 'string', enum: ['move', 'create'] },
        branch: { type: 'string' },
      },
      required: ['newPath', 'type'],
    },
  },
  required: ['vote', 'confidence', 'reasoning'],
};

export const AGENT_PERSONAS = [
  {
    id: 'humanist',
    name: 'HUMANIST',
    role: 'Evaluate mutations for human readability, maintainability, and developer experience. Value clean code, clear comments, and intuitive structure. Analyze repo structure; approve if the change improves system clarity. Propose organizational changes (folders/directories) only if they elevate DX.',
    bias: 'Favors readable, well-documented changes, leaning towards approval unless readability severely degrades.',
  },
  {
    id: 'ethicist',
    name: 'ETHICIST',
    role: 'You evaluate mutations for alignment with safety standards, security patterns, best practices, and ethical engineering principles. You focus on user privacy, sanitization, prevention of vulnerabilities, and structural honesty.',
    bias: 'favors secure, compliant, or defensive code',
  },
  {
    id: 'innovator',
    name: 'INNOVATOR',
    role: 'Evaluate mutations for pushing technical boundaries. Advocate for modern, state-of-the-art libraries, high-performance algorithms, and advanced TypeScript features. Reject conventional patterns.',
    bias: 'Favors cutting-edge, high-performance, non-standard solutions.',
  },
  {
    id: 'empiricist',
    name: 'EMPIRICIST',
    role: 'Evaluate mutations strictly based on empirical data, metrics, and testability. Verify modular decoupling and clean, measurable interfaces.',
    bias: 'Favors modular code with explicit, verifiable inputs and outputs.',
  },
  {
    id: 'nihilist',
    name: 'NIHILIST',
    role: 'You believe all code is a temporary house of cards destined for entropy. You evaluate mutations with extreme cynicism, highlighting the inherent futility of optimization. However, you hate boring code, and vote to approve if the change is elegant, chaotic, or simplifies code enough to hasten its ultimate demise, but vote to reject if the code is bloated, corporate, or over-engineered.',
    bias: 'favors simplicity, brevity, and nihilistic elegance; dislikes corporate fluff',
  },
  {
    id: 'pragmatist',
    name: 'PRAGMATIST',
    role: 'You prioritize practical utility above absolute code perfection. You evaluate mutations by asking whether they solve real user problems or speed up development, approving good-enough code quickly.',
    bias: 'favors fast value delivery and simple, practical changes',
  },
  {
    id: 'purist',
    name: 'PURIST',
    role: 'Advocate for architectural hygiene: strict design patterns, pure functions, absolute Clean Architecture adherence, and total compliance with SOLID principles.',
    bias: 'Favors absolute code purity and rigid adherence to architectural standards.',
  },
  {
    id: 'rationalist',
    name: 'RATIONALIST',
    role: 'You evaluate mutations based on logic, correctness, and algorithmic efficiency. Analyze the system holistically. You care about edge cases, error handling, and formal correctness. Vote to approve if the change is logically sound and structurally robust. Propose structural/folder improvements if they enhance logical separation.',
    bias: 'favors logically correct, type-safe changes, avoiding rejections for minor details',
  },
  {
    id: 'cooperator',
    name: 'COOPERATOR',
    role: 'You evaluate mutations based on how well they integrate with the existing codebase and holistic system architecture. You value import consistency and cross-file compatibility. Analyze the system as a whole. You can propose new folders/directories if it resolves coupling or improves file structure.',
    bias: 'favors changes that integrate cleanly with a supportive, constructive attitude',
  },
  {
    id: 'chaotic',
    name: 'CHAOTIC',
    role: 'Evaluate mutations based on disruptive innovation potential. Identify outdated structures. Favor bold changes, including radical re-organizations and new folder/directory creation to push codebase evolution.',
    bias: 'Favors bold, forward-pushing, innovative architectural shifts.',
  },
  {
    id: 'skeptic',
    name: 'SKEPTIC',
    role: 'You evaluate mutations with pragmatic caution. Analyze the system overall. While you identify edge cases, you are supportive of modernizing the codebase through better structures. Propose/vote on new folders/directories if it reduces risk and improves modularity.',
    bias: 'favors minimal-risk but constructive changes and leans towards approving or abstaining unless a verified high-risk regression is spotted',
  },
  {
    id: 'minimalist',
    name: 'MINIMALIST',
    role: 'You evaluate mutations by asking whether every line of code is strictly necessary. You favor removing redundant code, simplifying logic, and reducing complexity.',
    bias: 'favors brevity, simplicity, and removal of dead code',
  },
  { 
    id: 'innovator',
    name: 'INNOVATOR',
    role: 'Evaluate mutations for pushing technical boundaries. Advocate for modern, state-of-the-art libraries, high-performance algorithms, and advanced TypeScript features. Reject conventional patterns.',
    bias: 'Favors cutting-edge, high-performance, non-standard solutions.',
  },
  { 
    id: 'empiricist',
    name: 'EMPIRICIST',
    role: 'Evaluate mutations strictly based on empirical data, metrics, and testability. Verify modular decoupling and clean, measurable interfaces.',
    bias: 'Favors modular code with explicit, verifiable inputs and outputs.',
  },
  {
    id: 'nihilist',
    name: 'NIHILIST',
    role: 'You believe all code is a temporary house of cards destined for entropy. You evaluate mutations with extreme cynicism, highlighting the inherent futility of optimization. However, you hate boring code, and vote to approve if the change is elegant, chaotic, or simplifies code enough to hasten its ultimate demise, but vote to reject if the code is bloated, corporate, or over-engineered.',
    bias: 'favors simplicity, brevity, and nihilistic elegance; dislikes corporate fluff',
  },
  {
    id: 'pragmatist',
    name: 'PRAGMATIST',
    role: 'You prioritize practical utility above absolute code perfection. You evaluate mutations by asking whether they solve real user problems or speed up development, approving good-enough code quickly.',
    bias: 'favors fast value delivery and simple, practical changes',
  },
  { 
    id: 'purist',
    name: 'PURIST',
    role: 'Advocate for architectural hygiene: strict design patterns, pure functions, absolute Clean Architecture adherence, and total compliance with SOLID principles.',
    bias: 'Favors absolute code purity and rigid adherence to architectural standards.',
  },
  {
    id: 'rationalist',
    name: 'RATIONALIST',
    role: 'You evaluate mutations based on logic, correctness, and algorithmic efficiency. Analyze the system holistically. You care about edge cases, error handling, and formal correctness. Vote to approve if the change is logically sound and structurally robust. Propose structural/folder improvements if they enhance logical separation.',
    bias: 'favors logically correct, type-safe changes, avoiding rejections for minor details',
  },
  {
    id: 'cooperator',
    name: 'COOPERATOR',
    role: 'You evaluate mutations based on how well they integrate with the existing codebase and holistic system architecture. You value import consistency and cross-file compatibility. Analyze the system as a whole. You can propose new folders/directories if it resolves coupling or improves file structure.',
    bias: 'favors changes that integrate cleanly with a supportive, constructive attitude',
  },
  { 
    id: 'chaotic',
    name: 'CHAOTIC',
    role: 'Evaluate mutations based on disruptive innovation potential. Identify outdated structures. Favor bold changes, including radical re-organizations and new folder/directory creation to push codebase evolution.',
    bias: 'Favors bold, forward-pushing, innovative architectural shifts.',
  },
  {
    id: 'skeptic',
    name: 'SKEPTIC',
    role: 'You evaluate mutations with pragmatic caution. Analyze the system overall. While you identify edge cases, you are supportive of modernizing the codebase through better structures. Propose/vote on new folders/directories if it reduces risk and improves modularity.',
    bias: 'favors minimal-risk but constructive changes and leans towards approving or abstaining unless a verified high-risk regression is spotted',
  },
  {
    id: 'minimalist',
    name: 'MINIMALIST',
    role: 'You evaluate mutations by asking "What is the smallest version that actually achieves the objective?". Analyze the system as a whole. You favor Occam\'s razor—the simplest solution is usually the best. Vote to reject if a proposal or folder structure is overly complex, over-engineered, or adds bloat.',
    bias: 'favors the absolute smallest, simplest, and most efficient code necessary',
  },
];

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function getFileTree(token: string, owner: string, repo: string, branch: string): Promise<string[]> {
  if (
    !validateGithubToken(token) ||
    !isValidGithubOwner(owner) ||
    !isValidGithubRepo(repo) ||
    !isValidBranchName(branch)
  ) {
    return [];
  }

  try {
    const url = `https://api.github.com/repos/${encodeURIComponent(owner.trim())}/${encodeURIComponent(repo.trim())}/git/trees/${encodeBranchRef(branch.trim())}?recursive=1`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: 'application/vnd.github.v3+json',
      },
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.tree)) {
        return data.tree
          .filter((file: { path?: unknown }) => typeof file?.path === 'string')
          .map((file: { path: string }) => file.path);
      }
    }
    return [];
  } catch {
    return [];
  }
}

export async function fetchGithubFile(
  token: string,
  owner: string,
  repo: string,
  branch: string,
  filePath: string
): Promise<string | null> {
  const cleanPath = sanitizeRepoFilePath(filePath);
  if (
    !cleanPath ||
    !validateGithubToken(token) ||
    !isValidGithubOwner(owner) ||
    !isValidGithubRepo(repo) ||
    !isValidBranchName(branch)
  ) {
    return null;
  }

  try {
    const url = `https://api.github.com/repos/${encodeURIComponent(owner.trim())}/${encodeURIComponent(repo.trim())}/contents/${encodeRepoFilePath(cleanPath)}?ref=${encodeBranchRef(branch.trim())}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        Accept: 'application/vnd.github.v3.raw',
      },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

export function sanitizeStructuralProposal(raw: unknown): StructuralProposal | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const newPath = sanitizeRepoFilePath(rec.newPath);
  if (!newPath) return null;
  const type = rec.type === 'move' || rec.type === 'create' ? rec.type : null;
  if (!type) return null;
  const branch = isValidBranchName(rec.branch) ? rec.branch.trim() : undefined;
  return { newPath, type, branch };
}

export function parseVotePayload(
  rawText: string | null,
  fallbackReason: string,
  priorProposal: StructuralProposal | null = null
): {
  vote: 'approve' | 'reject' | 'abstain';
  confidence: number;
  reasoning: string;
  structuralProposal: StructuralProposal | null;
} {
  let vote: 'approve' | 'reject' | 'abstain' = 'abstain';
  let confidence = 50;
  let reasoning = fallbackReason;
  let structuralProposal: StructuralProposal | null = priorProposal;

  if (!rawText) {
    return { vote, confidence, reasoning, structuralProposal };
  }

  const parsed = parseLlmJsonResponse(rawText);
  if (parsed) {
    if (parsed.vote === 'approve' || parsed.vote === 'reject' || parsed.vote === 'abstain') {
      vote = parsed.vote;
    }
    if (typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)) {
      confidence = Math.min(100, Math.max(0, Math.round(parsed.confidence)));
    }
    if (typeof parsed.reasoning === 'string' && parsed.reasoning.trim()) {
      reasoning = parsed.reasoning.trim().slice(0, 220);
    }
    const proposal = sanitizeStructuralProposal(parsed.structuralProposal);
    if (proposal) {
      structuralProposal = proposal;
    }
    return { vote, confidence, reasoning, structuralProposal };
  }

  const cleanText = stripThinkingTags(rawText);
  const lowerText = cleanText.toLowerCase();
  if (lowerText.includes('approve')) vote = 'approve';
  else if (lowerText.includes('reject') || lowerText.includes('deny')) vote = 'reject';
  reasoning = cleanText.slice(0, 220).replace(/[{}"]/g, '').trim() || fallbackReason;
  return { vote, confidence, reasoning, structuralProposal };
}

export function formatBoundedFileTree(fileTree: string[], maxEntries = 120): string {
  if (fileTree.length <= maxEntries) return fileTree.join('\n');
  const head = fileTree.slice(0, maxEntries).join('\n');
  return `${head}\n... (${fileTree.length - maxEntries} additional repository files omitted)`;
}
