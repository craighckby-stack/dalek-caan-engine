'use client';

/**
 * MutationHistoryPanel.tsx — TypeScript React module (180 lines, complexity 4/10)
 * Key units: MutationHistoryPanel, statusColor, riskColor, formatDate
 */
import { useState, useEffect, useRef } from 'react';
import { COLORS } from '@/lib/constants';
import { Activity } from 'lucide-react';

interface MutationRecord {
  id: string;
  filePath: string;
  riskScore: number;
  status: string;
  commitSha: string;
  createdAt: string;
  provider: string;
}

interface MutationHistoryPanelProps {
  sessionId: string;
  refreshTrigger?: number; // increment to force re-fetch
}

export default function MutationHistoryPanel({ sessionId, refreshTrigger }: MutationHistoryPanelProps) {
  const [mutations, setMutations] = useState<MutationRecord[]>([]);
  const [expanded, setExpanded] = useState(false);
  const fetchedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!sessionId) return;
    // Re-fetch when refreshTrigger changes (new mutation applied/rejected)
    if (fetchedRef.current === sessionId && refreshTrigger === undefined) return;
    fetchedRef.current = sessionId;

    let cancelled = false;
    const controller = new AbortController();
    const signal = controller.signal;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const loadHistory = async (attempt: number) => {
      try {
        const res = await fetch('/api/brain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'get-mutation-history', sessionId, limit: 20 }),
          signal,
        });
        if (!res.ok) {
          if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < 2 && !cancelled) {
            retryTimer = setTimeout(() => {
              void loadHistory(attempt + 1);
            }, 1200 * (attempt + 1));
            return;
          }
          if (res.status === 502 || res.status === 503 || res.status === 504) return;
          throw new Error(`HTTP ${res.status}`);
        }
        const data = await res.json().catch(() => null);
        if (!cancelled && data?.success && Array.isArray(data.mutations)) {
          setMutations(data.mutations);
        }
      } catch (error) {
        if (error instanceof Error && error.name !== 'AbortError' && !cancelled) {
          console.error('Fetch error:', error);
        }
      }
    };

    void loadHistory(0);

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      controller.abort();
    };
  }, [sessionId, refreshTrigger]);

  if (!sessionId) return <div className="dalek-panel p-4 text-sm text-center">Loading session ID...</div>;
  if (mutations.length === 0 && sessionId) return <div className="dalek-panel p-4 text-sm text-center">No mutations found for this session.</div>;

  const displayedMutations = expanded ? mutations : mutations.slice(0, 3);
  const applied = mutations.filter((m) => m.status === 'applied').length;
  const rejected = mutations.filter((m) => m.status === 'rejected').length;
  const pending = mutations.filter((m) => m.status === 'pending').length;

  const statusColor = (status: string) => {
    switch (status) {
      case 'applied': return COLORS.green;
      case 'rejected': return COLORS.dalekRed;
      case 'approved': return COLORS.cyan;
      case 'pending': return COLORS.gold;
      case 'failed': return COLORS.dalekRed;
      default: return COLORS.textMuted;
    }
  };

  const riskColor = (risk: number) => {
    if (risk <= 3) return COLORS.cyan;
    if (risk <= 6) return COLORS.gold;
    return COLORS.dalekRed;
  };

  const formatDate = (dateStr: string) => {
    try {
      return new Date(dateStr).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  return (
    <div className="dalek-panel rounded-lg p-4 space-y-3">
      <div
        className="dalek-panel-header py-2 px-1 flex items-center justify-between cursor-pointer"
        onClick={() => setExpanded(!expanded)}
      >
        <div className="flex items-center gap-2">
          <Activity size={14} style={{ color: COLORS.cyan }} />
          <span style={{ fontSize: '11px' }}>MUTATION HISTORY</span>
        </div>
        <div className="flex items-center gap-2">
          <span style={{ fontSize: '8px', color: COLORS.textMuted, fontFamily: 'var(--font-orbitron), sans-serif' }}>
            {applied} applied / {rejected} rejected / {pending} pending
          </span>
          <span style={{ fontSize: '8px', color: COLORS.textDim }}>
            {expanded ? '\u25B2' : '\u25BC'}
          </span>
        </div>
      </div>

      <div className="space-y-1.5">
        {displayedMutations.map((m) => (
          <div
            key={m.id}
            className="px-3 py-2 rounded"
            style={{ background: '#080808', border: `1px solid ${statusColor(m.status)}15` }}
          >
            <div className="flex items-center gap-2">
              <span
                style={{
                  fontSize: '7px',
                  fontFamily: 'var(--font-orbitron), sans-serif',
                  fontWeight: 700,
                  color: statusColor(m.status),
                  letterSpacing: '0.05em',
                }}
              >
                {m.status.toUpperCase().slice(0, 4)}
              </span>
              <span
                style={{
                  fontSize: '9px',
                  color: COLORS.textDim,
                  fontFamily: 'var(--font-share-tech-mono), monospace',
                  flex: 1,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {m.filePath.split('/').pop()}
              </span>
              <span
                style={{
                  fontSize: '8px',
                  color: riskColor(m.riskScore),
                  fontWeight: 600,
                }}
              >
                {m.riskScore}/10
              </span>
              <span style={{ fontSize: '7px', color: '#444' }}>
                {formatDate(m.createdAt)}
              </span>
            </div>
            {m.commitSha && (
              <div style={{ fontSize: '7px', color: '#333', marginTop: '2px', paddingLeft: '2px' }}>
                commit: {m.commitSha.slice(0, 7)}
                {m.provider && ` via ${m.provider}`}
              </div>
            )}
          </div>
        ))}
      </div>

      {mutations.length > 3 && (
        <button
          onClick={() => setExpanded(!expanded)}
          style={{
            fontSize: '8px',
            color: COLORS.textMuted,
            fontFamily: 'var(--font-orbitron), sans-serif',
            letterSpacing: '0.05em',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            width: '100%',
            textAlign: 'center',
            padding: '4px',
          }}
        >
          {expanded ? '\u25B2 COLLAPSE' : `\u25BC SHOW ALL (${mutations.length})`}
        </button>
      )}
    </div>
  );
}
