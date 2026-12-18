import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const globalForPrisma = globalThis as {
  prisma?: PrismaClient;
};

const prismaDir = path.join(process.cwd(), 'prisma');

const dbPath = path.join(prismaDir, 'dev.db');

export interface DbRecoveryResult {
  readonly ok: boolean;
  readonly action: 'skipped' | 'schema-sync' | 'backup-and-rebuild';
  readonly backupPath?: string;
  readonly error?: string;
}



function cleanupWalFiles(): void {
  for (const suffix of ['-wal', '-shm']) {
    const file = path.join(prismaDir, `dev.db${suffix}`);
    if (fs.existsSync(file)) {
      try {
        fs.unlinkSync(file);
      } catch {
        // Best-effort journal cleanup before recovery
      }
    }
  }
}

let prismaInstance: PrismaClient | null = null;
let isHealing = false;
let lastDbRecoveryError: string | null = null;

function getCliDatabaseEnv(): NodeJS.ProcessEnv {
  // Always point Prisma CLI explicitly at prisma/dev.db so schema-relative paths never drift to prisma/prisma/dev.db
  return {
    ...process.env,
    DATABASE_URL: `file:${dbPath}`,
  };
}

function getPrismaInstance(): PrismaClient {
  if (prismaInstance) {
    return prismaInstance;
  }

  if (process.env.NODE_ENV !== 'production' && globalForPrisma.prisma) {
    prismaInstance = globalForPrisma.prisma;
    return prismaInstance;
  }

  const sqliteUrl = `file:${dbPath}?connection_limit=1&socket_timeout=15`;
  prismaInstance = new PrismaClient({
    datasources: {
      db: {
        url: sqliteUrl,
      },
    },
    log: process.env.NODE_ENV === 'development' ? ['error'] : [],
  });

  if (process.env.NODE_ENV !== 'production') {
    globalForPrisma.prisma = prismaInstance;
  }

  return prismaInstance;
}

function runPrismaDbPush(acceptDataLoss: boolean): void {
  const localPrismaBin = path.join(process.cwd(), 'node_modules', '.bin', 'prisma');
  const args = ['db', 'push', '--skip-generate'];
  if (acceptDataLoss) {
    args.push('--accept-data-loss');
  }

  if (fs.existsSync(localPrismaBin)) {
    execFileSync(localPrismaBin, args, {
      cwd: process.cwd(),
      env: getCliDatabaseEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    });
    return;
  }

  execFileSync('npx', ['prisma', ...args], {
    cwd: process.cwd(),
    env: getCliDatabaseEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });
}

function disconnectActivePrisma(): void {
  if (!prismaInstance) return;
  try {
    const staleInstance = prismaInstance;
    prismaInstance = null;
    if (globalForPrisma.prisma) {
      globalForPrisma.prisma = undefined;
    }
    staleInstance.$disconnect().catch(() => {});
  } catch {
    // Ignore disconnect errors while releasing handles
  }
}

export function getLastDbRecoveryError(): string | null {
  return lastDbRecoveryError;
}

export function performSelfHealing(options?: { forceRebuild?: boolean }): DbRecoveryResult {
  if (isHealing) {
    return {
      ok: false,
      action: 'skipped',
      error: 'Database recovery already in progress.',
    };
  }

  isHealing = true;
  try {
    fs.mkdirSync(prismaDir, { recursive: true });
    disconnectActivePrisma();

    const existedBefore = fs.existsSync(dbPath);
    const forceRebuild = options?.forceRebuild === true;

    // 1. Non-destructive schema sync first when DB is missing or just lacks tables/columns
    if (!forceRebuild) {
      try {
        runPrismaDbPush(false);
        lastDbRecoveryError = null;
        return { ok: true, action: 'schema-sync' };
      } catch (syncErr) {
        const syncMsg = syncErr instanceof Error ? syncErr.message : String(syncErr);
        console.warn('[Database Setup] Non-destructive schema sync failed:', syncMsg);
        if (!existedBefore) {
          lastDbRecoveryError = syncMsg;
          return { ok: false, action: 'schema-sync', error: syncMsg };
        }
      }
    }

    // 2. Preserve existing SQLite file in a timestamped backup before rebuilding
    let backupPath: string | undefined;
    if (fs.existsSync(dbPath)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      backupPath = path.join(prismaDir, `dev.db.corrupt.${stamp}.bak`);
      fs.renameSync(dbPath, backupPath);
      console.warn(`[Database Setup] Preserved previous database at ${backupPath} before rebuild.`);
    }
    cleanupWalFiles();

    runPrismaDbPush(false);
    lastDbRecoveryError = null;
    return { ok: true, action: 'backup-and-rebuild', backupPath };
  } catch (healErr) {
    const errMsg = healErr instanceof Error ? healErr.message : String(healErr);
    lastDbRecoveryError = errMsg;
    console.error('[Database Setup] Self-healing failure:', errMsg);
    return { ok: false, action: 'backup-and-rebuild', error: errMsg };
  } finally {
    isHealing = false;
  }
}

// Initialize missing SQLite DB cleanly at boot without deleting existing data
if (!fs.existsSync(dbPath)) {
  const initRes = performSelfHealing();
  if (!initRes.ok) {
    console.error('[Database Setup] Initial schema creation failed:', initRes.error);
  }
}

function isCorruptOrMissingSchemaError(err: unknown): { recoverable: boolean; corrupt: boolean } {
  const errRecord = err && typeof err === 'object' ? (err as { message?: unknown; stack?: unknown }) : null;
  const errMsg = String(errRecord?.message || errRecord?.stack || err || '').toLowerCase();
  const corrupt =
    errMsg.includes('malformed') ||
    errMsg.includes('corrupt') ||
    errMsg.includes('disk image') ||
    errMsg.includes('sqlite_corrupt') ||
    errMsg.includes('database_closed') ||
    errMsg.includes('connectorerror') ||
    errMsg.includes('sqliteerror');
  const missingTable =
    errMsg.includes('does not exist in the current database') ||
    errMsg.includes('no such table');
  return {
    recoverable: corrupt || missingTable,
    corrupt,
  };
}

function createCallableProxy(prop: string | symbol): unknown {
  const dummy = () => {};

  return new Proxy(dummy, {
    apply(_, __, args: unknown[]) {
      const execute = async (attempt = 1): Promise<unknown> => {
        const activePrisma = getPrismaInstance() as unknown as Record<string | symbol, unknown>;
        const method = activePrisma[prop];
        if (typeof method !== 'function') {
          throw new Error(`Prisma method "${String(prop)}" is not a function.`);
        }
        try {
          const result = (method as (...methodArgs: unknown[]) => unknown).apply(activePrisma, args);
          if (
            result &&
            typeof result === 'object' &&
            'then' in result &&
            typeof (result as PromiseLike<unknown>).then === 'function'
          ) {
            return await (result as PromiseLike<unknown>);
          }
          return result;
        } catch (err: unknown) {
          const check = isCorruptOrMissingSchemaError(err);
          if (check.recoverable && attempt < 2) {
            console.error(`[Prisma Proxy Direct] Database error on ${String(prop)}. Attempting recovery...`);
            const heal = performSelfHealing({ forceRebuild: check.corrupt });
            if (!heal.ok) {
              const origMsg = err instanceof Error ? err.message : String(err);
              throw new Error(`Database error (${origMsg}); recovery failed: ${heal.error || 'unknown error'}`);
            }
            return execute(attempt + 1);
          }
          throw err;
        }
      };
      return execute();
    },

    get(_, subProp) {
      if (subProp === 'then' || subProp === 'toJSON' || typeof subProp === 'symbol') {
        return undefined;
      }

      return function (...args: unknown[]) {
        const execute = async (attempt = 1): Promise<unknown> => {
          const activePrisma = getPrismaInstance() as unknown as Record<string | symbol, unknown>;
          const model = activePrisma[prop] as Record<string | symbol, unknown> | undefined;
          if (!model) {
            throw new Error(`Prisma model or method "${String(prop)}" not found.`);
          }
          const method = model[subProp];
          if (typeof method !== 'function') {
            throw new Error(
              `Prisma method "${String(subProp)}" on model/service "${String(prop)}" is not a function.`
            );
          }

          try {
            const result = (method as (...methodArgs: unknown[]) => unknown).apply(model, args);
            if (
              result &&
              typeof result === 'object' &&
              'then' in result &&
              typeof (result as PromiseLike<unknown>).then === 'function'
            ) {
              return await (result as PromiseLike<unknown>);
            }
            return result;
          } catch (err: unknown) {
            const check = isCorruptOrMissingSchemaError(err);
            if (check.recoverable && attempt < 2) {
              console.error(
                `[Prisma Proxy Model] Database error on ${String(prop)}.${String(subProp)}. Attempting recovery...`
              );
              const heal = performSelfHealing({ forceRebuild: check.corrupt });
              if (!heal.ok) {
                const origMsg = err instanceof Error ? err.message : String(err);
                throw new Error(`Database error (${origMsg}); recovery failed: ${heal.error || 'unknown error'}`);
              }
              return execute(attempt + 1);
            }
            throw err;
          }
        };

        return execute();
      };
    },
  });
}

export const db = new Proxy({} as PrismaClient, {
  get(_, prop) {
    if (prop === 'then' || prop === 'toJSON' || typeof prop === 'symbol') {
      return undefined;
    }
    return createCallableProxy(prop);
  },
});