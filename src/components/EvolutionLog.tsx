'use client';

// EvolutionLog.tsx
// Displays a chronological log of system mutations or events. Integrates aesthetic patterns from WIRE_ENTROPY and upholds strict Darlek architecture for real-time system telemetry visualization.

/** @file @description Logs critical system state changes, mutations, and external events in a concise, performance-optimized UI component. */
import React from 'react';
import type { EvolutionLogEntry } from '@/lib/types';
import { COLORS, LOG_TYPE_ICONS, LOG_TYPE_COLORS } from '@/lib/constants';
import { ScrollText } from 'lucide-react';
import { memo } from 'react';

interface EvolutionLogProps {
  entries: EvolutionLogEntry[];
}

const EvolutionLog: React.FC<EvolutionLogProps> = ({ entries }) => {
  const formatTime = (timestamp: Date | number): string => {
    return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  return (
    <div className="dalek-panel rounded-lg p-4 space-y-3 flex flex-col max-h-[280px]">
      <div className="dalek-panel-header py-2 px-1 flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-2">
          <ScrollText size={14} className="text-[var(--dalekRed)]" />
          <span className="text-[11px]">EVOLUTION LOG</span>
        </div>
        <span className="text-[9px] text-[var(--textMuted)]">
          {entries.length} EVENTS
        </span>
      </div>

      <div className="flex-1 overflow-y-auto dalek-scrollbar space-y-1 min-h-0">
        {entries.length === 0 ? (
          <div className="flex items-center justify-center py-6">
            <span className="text-[10px] text-[var(--textMuted)] font-mono tracking-tighter">No events recorded yet.</span>
          </div>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              className="flex items-start gap-2 px-2 py-1.5 rounded-sm bg-[#060606]"
            >
              <span
                className="text-[10px] flex-shrink-0 leading-none text-center w-[14px]"
                style={{ color: LOG_TYPE_COLORS[entry.type] || COLORS.textDim }}
              >
                {LOG_TYPE_ICONS[entry.type] || '●'}
              </span>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className="text-[7px] font-bold tracking-[0.1em] font-orbitron"
                    style={{ color: LOG_TYPE_COLORS[entry.type] || COLORS.textDim }}
                  >
                    {entry.type}
                  </span>
                  <span className="text-[8px] text-[var(--textMuted)] font-mono">
                    {formatTime(entry.timestamp)}
                  </span>
                </div>
                <p
                  className="text-[10px] text-[var(--textDim)] leading-snug font-mono truncate"
                >
                  {entry.description}
                </p>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

export default memo(EvolutionLog);
