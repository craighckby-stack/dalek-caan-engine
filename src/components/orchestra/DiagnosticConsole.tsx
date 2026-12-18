'use client';

// Header comment block for source code
/**
 * DiagnosticConsole: Displays real-time, structured logs from the Orchestra execution.
 * Siphoned patterns: Robust lifecycle handling, structured data parsing, and theme-driven styling from self-mutating/dashboard projects (e.g., WIRE_ENTROPY, EMG).
 * Architectural Integration: Provides a dedicated visualization layer for Orchestra state, ensuring observability alignment with distributed tracing principles found in user/global microservice repositories (e.g., Distributed-Cron-Go).
 * @param {{ logs: OrchestraDiagnosticLog[], visible: boolean }} props - Component properties.
 */

import { useRef, useEffect, useMemo } from 'react';
import { Terminal } from 'lucide-react';
import { COLORS } from '@/lib/constants';
import type { OrchestraDiagnosticLog } from '@/lib/types';
import { formatTime } from '@/lib/utils'; // Safe utility from system libraries

type LogType = OrchestraDiagnosticLog['type'];

// Strict type mapping ensuring exhaustiveness on LogType
const logTypeConfig: Record<LogType, { color: string; icon: React.ReactNode }> = {
  call: { color: COLORS.gold, icon: '→' },
  response: { color: COLORS.green, icon: '✓' },
  error: { color: COLORS.dalekRed, icon: '✗' },
  info: { color: COLORS.cyan, icon: '●' },
};

interface DiagnosticConsoleProps {
  logs: OrchestraDiagnosticLog[];
  visible: boolean;
}

export default function DiagnosticConsole({ logs, visible }: DiagnosticConsoleProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // Lifecycle effect: Auto-scroll when logs update or visibility changes. 
  // Dependency on 'logs' array reference is crucial for correct update detection.
  useEffect(() => {
    if (scrollRef.current && visible) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [visible, logs]); // Dependency updated to 'logs' for robust reactivity

  const renderedLogs = useMemo(() => {
    if (!Array.isArray(logs)) return [];
    return logs.map((log) => {
      const config = logTypeConfig[log.type] ?? logTypeConfig.info;
      
      return (
        <div key={log.id} className="flex items-start gap-2 px-1 py-0.5 text-xs">
          <span className="opacity-50 flex-shrink-0 font-mono text-[0.875rem]">
            {formatTime(log.timestamp)}
          </span>
          <span className="flex-shrink-0">{config.icon}</span>
          {log.agent && (
            <span className="text-dim flex-shrink-0">[{log.agent}]</span>
          )}
          <span className="break-words flex-grow" style={{ color: config.color }}>{log.message}</span>
          {log.latencyMs !== undefined && (
            <span className="text-muted flex-shrink-0 ml-auto text-[0.875rem]">
              {log.latencyMs}ms
            </span>
          )}
        </div>
      );
    });
  }, [logs]);

  if (!visible || !Array.isArray(logs) || logs.length === 0) return null;

  // Structure optimized for high-performance UI/ux consistency mandated by elite projects
  return (
    <div
      className="rounded-lg overflow-hidden transition-all duration-300 border"
      style={{ border: `1px solid ${COLORS.panelBorder}`, backgroundColor: COLORS.darkPanel }}
    >
      <div
        className="flex items-center gap-2 px-3 py-2 text-xs"
        style={{
          borderBottom: `1px solid ${COLORS.panelBorder}`,
          fontFamily: 'var(--font-orbitron), sans-serif',
          letterSpacing: '0.12em',
          color: COLORS.textMuted,
        }}
      >
        <Terminal size={10} style={{ color: COLORS.green }} />
        API DIAGNOSTIC CONSOLE
        <span className="ml-auto" style={{ fontFamily: 'var(--font-share-tech-mono), monospace' }}>
          {logs.length} entries
        </span>
      </div>
      <div
        ref={scrollRef}
        className="dalek-scrollbar p-2 space-y-1 max-h-48 overflow-y-auto font-mono text-xs"
        style={{ fontFamily: 'var(--font-share-tech-mono), monospace', lineHeight: 1.4 }}
      >
        {renderedLogs}
      </div>
    </div>
  );
}