/**
 * V1 AES-256-GCM Encrypted Server Token Vault
 * Keeps GitHub, NVIDIA NIM, and Gemini credentials encrypted at rest on the server
 * (mode 0o600 under `.git/info/`) so plaintext secrets never need to be stored in browser localStorage.
 */

import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';

export interface VaultSecrets {
  github?: string;
  nvidia?: string;
  gemini?: string;
  nvidiaModel?: string;
  updatedAt?: string; // ISO 8601 format recommended for consistency
}

export interface VaultPublicStatus {
  configured: boolean;
  github: boolean;
  nvidia: boolean;
  gemini: boolean;
  nvidiaModel?: string;
  maskedGithub?: string;
  maskedNvidia?: string;
  maskedGemini?: string;
  storage: 'aes-256-gcm';
  updatedAt?: string; // ISO 8601 format recommended
}

interface SealedVaultEnvelope {
  version: 1;
  alg: 'aes-256-gcm';
  iv: string; // Initialization Vector
  tag: string; // Authentication Tag
  ciphertext: string;
}

const VALID_NVIDIA_MODEL_RE = /^[a-zA-Z0-9._/-]{2,120}$/;
// Regex enforces valid NVIDIA model identifiers (2-120 chars, alphanumeric and common separators).

function resolveVaultPaths(): { keyPath: string; vaultPath: string } {
  const cwd = process.cwd();
  const baseDir = fs.existsSync(path.join(cwd, '.git'))
    ? path.join(cwd, '.git', 'info')
    : os.tmpdir();
  return {
    keyPath: path.join(baseDir, 'darlek-vault.key'),
    vaultPath: path.join(baseDir, 'darlek-token-vault.enc'),
  };
}

function writeAtomicPrivateFile(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function getOrCreateMasterKey(createIfMissing: boolean): Buffer | null {
  const { keyPath } = resolveVaultPaths();
  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ keyPath)) {
      const hex = fs.readFileSync(/*turbopackIgnore: true*/ keyPath, 'utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
    if (!createIfMissing) return null;
    const key = crypto.randomBytes(32);
    writeAtomicPrivateFile(keyPath, key.toString('hex') + '\n');
    return key;
  } catch (err) {
    console.warn('[V1 TokenVault] Unable to access vault master key:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

const PLACEHOLDER_SECRET_RE = /^(?:__[A-Za-z0-9_.-]{4,}__|MY_GEMINI_API_KEY|YOUR_GEMINI_API_KEY|MY_NVIDIA_API_KEY|YOUR_NVIDIA_API_KEY|YOUR_API_KEY|GEMINI_API_KEY|NVIDIA_API_KEY|GITHUB_TOKEN|CHANGEME|REPLACE_ME|PLACEHOLDER)$/i;

function sanitizeSecretValue(raw: unknown, maxLen = 512): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed) || trimmed.length > maxLen || PLACEHOLDER_SECRET_RE.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function maskSecret(secret?: string): string | undefined {
  if (!secret || secret.length < 8) return secret ? '••••' : undefined;
  return `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}

/** Evaluates loadVaultSecrets cleanly within token-vault.ts. */
export function loadVaultSecrets(): VaultSecrets {
  const { vaultPath } = resolveVaultPaths();
  if (!fs.existsSync(/*turbopackIgnore: true*/ vaultPath)) return {};

  const key = getOrCreateMasterKey(false);
  if (!key) return {};

  try {
    const raw = fs.readFileSync(/*turbopackIgnore: true*/ vaultPath, 'utf8');
    const env = JSON.parse(raw) as SealedVaultEnvelope;
    if (
      !env ||
      env.version !== 1 ||
      env.alg !== 'aes-256-gcm' ||
      typeof env.iv !== 'string' ||
      typeof env.tag !== 'string' ||
      typeof env.ciphertext !== 'string'
    ) {
      return {};
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(env.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(env.tag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(env.ciphertext, 'hex')),
      decipher.final(),
    ]).toString('utf8');

    const parsed = JSON.parse(decrypted) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};

    return {
      github: sanitizeSecretValue(parsed.github),
      nvidia: sanitizeSecretValue(parsed.nvidia),
      gemini: sanitizeSecretValue(parsed.gemini),
      nvidiaModel:
        typeof parsed.nvidiaModel === 'string' && VALID_NVIDIA_MODEL_RE.test(parsed.nvidiaModel.trim())
          ? parsed.nvidiaModel.trim()
          : undefined,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
    };
  } catch {
    return {};
  }
}

export function saveVaultSecrets(partial: {
  github?: unknown;
  nvidia?: unknown;
  gemini?: unknown;
  nvidiaModel?: unknown;
}): VaultPublicStatus {
  const current = loadVaultSecrets();
  const next: VaultSecrets = { ...current, updatedAt: new Date().toISOString() };

  const gh = sanitizeSecretValue(partial.github);
  if (gh) next.github = gh;
  const nv = sanitizeSecretValue(partial.nvidia);
  if (nv) next.nvidia = nv;
  const gm = sanitizeSecretValue(partial.gemini);
  if (gm) next.gemini = gm;
  if (typeof partial.nvidiaModel === 'string' && VALID_NVIDIA_MODEL_RE.test(partial.nvidiaModel.trim())) {
    next.nvidiaModel = partial.nvidiaModel.trim();
  }

  const key = getOrCreateMasterKey(true);
  if (key) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([
      cipher.update(JSON.stringify(next), 'utf8'),
      cipher.final(),
    ]);
    const envelope: SealedVaultEnvelope = {
      version: 1,
      alg: 'aes-256-gcm',
      iv: iv.toString('hex'),
      tag: cipher.getAuthTag().toString('hex'),
      ciphertext: encrypted.toString('hex'),
    };
    const { vaultPath } = resolveVaultPaths();
    writeAtomicPrivateFile(vaultPath, JSON.stringify(envelope, null, 2));
  }

  return getVaultStatus(next);
}

export function clearVaultSecrets(): VaultPublicStatus {
  const { vaultPath } = resolveVaultPaths();
  try {
    if (fs.existsSync(/*turbopackIgnore: true*/ vaultPath)) {
      fs.rmSync(/*turbopackIgnore: true*/ vaultPath, { force: true });
    }
  } catch {
    // Best-effort cleanup
  }
  return getVaultStatus({});
}

function resolveEnvGithubToken(): string {
  const candidates = [
    process.env.GITHUB_TOKEN,
    process.env.GH_TOKEN,
    process.env.GITHUB_PAT,
    process.env.DARLEK_GITHUB_TOKEN,
    process.env.GIT_TOKEN,
    process.env.GH_PAT,
    process.env.Git,
    process.env.GIT,
  ];
  for (const val of candidates) {
    const clean = sanitizeSecretValue(val);
    if (clean) return clean;
  }
  for (const [k, val] of Object.entries(process.env)) {
    if (/^(git|git_?token|github(_?(pat|token|key))?)$/i.test(k)) {
      const clean = sanitizeSecretValue(val);
      if (clean) return clean;
    }
  }
  return '';
}

function resolveEnvNvidiaKey(): string {
  return (
    sanitizeSecretValue(process.env.NVIDIA_API_KEY) ||
    sanitizeSecretValue(process.env.NVIDIA_KEY) ||
    ''
  );
}

function resolveEnvGeminiKey(): string {
  return (
    sanitizeSecretValue(process.env.GEMINI_API_KEY) ||
    sanitizeSecretValue(process.env.NEXT_PUBLIC_GEMINI_API_KEY) ||
    ''
  );
}

export function getVaultStatus(preloaded?: VaultSecrets): VaultPublicStatus {
  const secrets = preloaded ?? loadVaultSecrets();
  const effectiveGithub = secrets.github || resolveEnvGithubToken();
  const effectiveNvidia = secrets.nvidia || resolveEnvNvidiaKey();
  const effectiveGemini = secrets.gemini || resolveEnvGeminiKey();
  const hasGithub = Boolean(effectiveGithub);
  const hasNvidia = Boolean(effectiveNvidia);
  const hasGemini = Boolean(effectiveGemini);

  return {
    configured: hasGithub || hasNvidia || hasGemini,
    github: hasGithub,
    nvidia: hasNvidia,
    gemini: hasGemini,
    nvidiaModel: secrets.nvidiaModel,
    maskedGithub: maskSecret(effectiveGithub),
    maskedNvidia: maskSecret(effectiveNvidia),
    maskedGemini: maskSecret(effectiveGemini),
    storage: 'aes-256-gcm',
    updatedAt: secrets.updatedAt,
  };
}

export function resolveGithubToken(candidate?: unknown): string {
  if (typeof candidate === 'string' && candidate.trim()) {
    return candidate.trim();
  }
  if (candidate && typeof candidate === 'object') {
    const obj = candidate as Record<string, unknown>;
    if (typeof obj.github === 'string' && obj.github.trim()) return obj.github.trim();
    if (typeof obj.githubToken === 'string' && obj.githubToken.trim()) return obj.githubToken.trim();
    if (typeof obj.token === 'string' && obj.token.trim()) return obj.token.trim();
    if (obj.apiKeys && typeof obj.apiKeys === 'object') {
      const nested = obj.apiKeys as Record<string, unknown>;
      if (typeof nested.github === 'string' && nested.github.trim()) return nested.github.trim();
      if (typeof nested.githubToken === 'string' && nested.githubToken.trim()) return nested.githubToken.trim();
      if (typeof nested.token === 'string' && nested.token.trim()) return nested.token.trim();
    }
  }
  const fromEnv = resolveEnvGithubToken();
  if (fromEnv) {
    return fromEnv;
  }
  return loadVaultSecrets().github || '';
}

