/**
 * route.ts — TypeScript module (289 lines, complexity 5/10)
 * Key units: clampFiniteInt, clampFiniteFloat, POST
 */
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';

const ALLOWED_MUTATION_STATUSES: ReadonlySet<string> = new Set(['pending', 'approved', 'rejected', 'applied', 'reverted', 'failed']);
const ALLOWED_HEALTH_STATES: ReadonlySet<string> = new Set(['healthy', 'warning', 'critical']);
const JSON_SANITIZATION_LIMIT = 10000;

function clampFiniteInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(min, Math.round(num)), max);
}

function clampFiniteFloat(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function sanitizeAndSerialize(value: unknown, maxLength: number = JSON_SANITIZATION_LIMIT): string {
  if (value === null || value === undefined) return '';
  const str = typeof value === 'string' ? value : JSON.stringify(value).slice(0, maxLength);
  return typeof str === 'string' ? str : '';
}

/** Evaluates POST cleanly within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const payload = body as Record<string, unknown>;
    const action = typeof payload.action === 'string' ? payload.action.trim() : '';

    switch (action) {
      case 'create-session': {
        const branch = typeof payload.branch === 'string' && payload.branch.trim()
          ? payload.branch.trim().slice(0, 255)
          : 'ALPHA';
        const session = await db.session.create({
          data: {
            branch,
            status: 'active' as const,
          },
        });
        return NextResponse.json({ success: true, session });
      }

      case 'get-active-session': {
        const active = await db.session.findFirst({
          where: { status: 'active' },
          orderBy: { startedAt: 'desc' },
        });
        return NextResponse.json({ success: true, session: active });
      }

      case 'record-mutation': {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
        const filePath = typeof payload.filePath === 'string' ? payload.filePath.trim() : '';
        if (!sessionId || !filePath) {
          return NextResponse.json({ error: 'sessionId and filePath required' }, { status: 400 });
        }

        const rawStatus = typeof payload.status === 'string' ? payload.status.trim() : 'pending';
        if (!ALLOWED_MUTATION_STATUSES.has(rawStatus)) {
          return NextResponse.json({ error: 'Invalid mutation status' }, { status: 400 });
        }

        const mutation = await db.$transaction(async (tx) => {
          const debateStr = sanitizeAndSerialize(payload.debateResult, 5000);
        const impactStr = sanitizeAndSerialize(payload.impactResult, 5000);
        const created = await tx.mutationHistory.create({
            data: {
              sessionId,
              filePath: filePath.slice(0, 1024),
              fileSha: typeof payload.fileSha === 'string' ? payload.fileSha.slice(0, 128) : '',
              originalCode: typeof payload.originalCode === 'string' ? payload.originalCode.slice(0, 50000) : '',
              proposedCode: typeof payload.proposedCode === 'string' ? payload.proposedCode.slice(0, 50000) : '',
              analysis: typeof payload.analysis === 'string' ? payload.analysis.slice(0, 5000) : '',
              riskScore: clampFiniteInt(payload.riskScore, 5, 1, 10),
              affectedFiles: sanitizeAndSerialize(Array.isArray(payload.affectedFiles) ? payload.affectedFiles : [], 5000),
              status: rawStatus as 'pending' | 'approved' | 'rejected' | 'applied' | 'reverted' | 'failed',
              commitSha: typeof payload.commitSha === 'string' ? payload.commitSha.slice(0, 128) : '',
              provider: typeof payload.provider === 'string' ? payload.provider.slice(0, 64) : '',
              debateResult: debateStr,
              impactResult: impactStr,
              errorMessage: typeof payload.errorMessage === 'string' ? payload.errorMessage.slice(0, 1000) : '',
            },
          });

          if (rawStatus === 'applied') {
            await tx.session.update({
              where: { id: sessionId },
              data: { mutationsApplied: { increment: 1 }, evolutionCycle: { increment: 1 } },
            });
          } else if (rawStatus === 'rejected') {
            await tx.session.update({
              where: { id: sessionId },
              data: { mutationsRejected: { increment: 1 } },
            });
          }

          return created;
        });

        return NextResponse.json({ success: true, mutation });
      }

      case 'record-rejection': {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
        const filePath = typeof payload.filePath === 'string' ? payload.filePath.trim() : '';
        if (!sessionId || !filePath) {
          return NextResponse.json({ error: 'sessionId and filePath required' }, { status: 400 });
        }

        const rejection = await db.rejectionRecord.create({
          data: {
            sessionId,
            filePath: filePath.slice(0, 1024),
            reason: typeof payload.reason === 'string' ? payload.reason : '',
            analysis: typeof payload.analysis === 'string' ? payload.analysis : '',
            riskScore: clampFiniteInt(payload.riskScore, 5, 1, 10),
            patternTags: JSON.stringify(Array.isArray(payload.patternTags) ? payload.patternTags : []),
          },
        });
        return NextResponse.json({ success: true, rejection });
      }

      case 'record-health': {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
        if (!sessionId) {
          return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
        }

        const metrics = payload.metrics && typeof payload.metrics === 'object'
          ? (payload.metrics as Record<string, unknown>)
          : {};
        const overallHealth =
          payload.overallHealth === 'healthy' || payload.overallHealth === 'warning' || payload.overallHealth === 'critical'
            ? payload.overallHealth
            : 'healthy';

        const snapshot = await db.$transaction(async (tx) => {
          const healthStatus = ALLOWED_HEALTH_STATES.has(String(overallHealth)) 
            ? (overallHealth as 'healthy' | 'warning' | 'critical') 
            : 'healthy';
        const created = await tx.healthSnapshot.create({
            data: {
              sessionId,
              structuralChange: clampFiniteFloat(metrics.structuralChange, 0, 0, 100),
              semanticSaturation: clampFiniteFloat(metrics.semanticSaturation, 0, 0, 100),
              velocity: clampFiniteFloat(metrics.velocity, 0, 0, 100),
              identityPreservation: clampFiniteFloat(metrics.identityPreservation, 1, 0, 100),
              capabilityAlignment: clampFiniteFloat(metrics.capabilityAlignment, 0, 0, 100),
              crossFileImpact: clampFiniteFloat(metrics.crossFileImpact, 0, 0, 100),
              overallHealth: healthStatus,
            },
          });
          await tx.session.update({
            where: { id: sessionId },
            data: { overallHealth },
          });
          return created;
        });

        return NextResponse.json({ success: true, snapshot });
      }

      case 'get-latest-applied-mutation': {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
        if (!sessionId) {
          return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
        }
        const mutation = await db.mutationHistory.findFirst({
          where: { sessionId, status: 'applied' },
          orderBy: { createdAt: 'desc' },
        });
        return NextResponse.json({ success: true, mutation });
      }

      case 'update-mutation-status': {
        const mutationId = typeof payload.mutationId === 'string' ? payload.mutationId.trim() : '';
        const status = typeof payload.status === 'string' ? payload.status.trim() : '';
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';

        if (!mutationId || !status || !ALLOWED_MUTATION_STATUSES.has(status)) {
          return NextResponse.json({ error: 'valid mutationId and status required' }, { status: 400 });
        }

        const updated = await db.$transaction(async (tx) => {
          const existing = await tx.mutationHistory.findUnique({ where: { id: mutationId } });
          if (!existing) {
            return null;
          }

          const updatedMutation = await tx.mutationHistory.update({
            where: { id: mutationId },
            data: { status: status as 'pending' | 'approved' | 'rejected' | 'applied' | 'reverted' | 'failed' },
          });

          const targetSessionId = sessionId || existing.sessionId;
          if (status === 'reverted' && existing.status === 'applied' && targetSessionId) {
            const session = await tx.session.findUnique({ where: { id: targetSessionId } });
            if (session) {
              await tx.session.update({
                where: { id: targetSessionId },
                data: {
                  mutationsApplied: Math.max(0, session.mutationsApplied - 1),
                  evolutionCycle: { increment: 1 },
                },
              });
            }
          } else if (status === 'applied' && existing.status !== 'applied' && targetSessionId) {
            await tx.session.update({
              where: { id: targetSessionId },
              data: {
                mutationsApplied: { increment: 1 },
                evolutionCycle: { increment: 1 },
              },
            });
          }

          return updatedMutation;
        });

        if (!updated) {
          return NextResponse.json({ error: 'Mutation record not found' }, { status: 404 });
        }

        return NextResponse.json({ success: true, mutation: updated });
      }

      case 'get-mutation-history': {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
        if (!sessionId) {
          return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
        }
        const limit = clampFiniteInt(payload.limit, 50, 1, 200);
        const mutations = await db.mutationHistory.findMany({
          where: { sessionId },
          orderBy: { createdAt: 'desc' },
          take: limit,
        });
        return NextResponse.json({ success: true, mutations });
      }

      case 'get-rejection-history': {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
        if (!sessionId) {
          return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
        }
        const rejections = await db.rejectionRecord.findMany({
          where: { sessionId },
          orderBy: { createdAt: 'desc' },
          take: 50,
        });
        return NextResponse.json({ success: true, rejections });
      }

      case 'get-stats': {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
        const where = sessionId ? { id: sessionId } : {};
        const session = await db.session.findFirst({
          where,
          orderBy: { startedAt: 'desc' },
          include: {
            _count: { select: { mutations: true, rejections: true, healthChecks: true } },
          },
        });
        return NextResponse.json({ success: true, session });
      }

      case 'close-session': {
        const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : '';
        if (!sessionId) {
          return NextResponse.json({ error: 'sessionId required' }, { status: 400 });
        }
        const closed = await db.session.update({
          where: { id: sessionId },
          data: { status: 'completed' as const },
        });
        return NextResponse.json({ success: true, session: closed });
      }

      default:
        return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
    }
  } catch (error) {
    console.error('BRAIN API error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
