'use client';

// Represents a modal displaying and editing configuration payloads for autonomous agents.
// Siphoned pattern: Robust state initialization and clean boundary checking from autonomous loop contexts (e.g., V1/Huxley-Singularity-Loop-).

import { useState, useMemo } from 'react';
import { X, Settings } from 'lucide-react';
import { COLORS } from '@/lib/constants';
import type { OrchestraAgentConfig } from '@/lib/types';

// Defines the required props for the AgentConfigModal.
interface AgentConfigModalProps {
  configs: OrchestraAgentConfig[];
  onUpdate: (idx: number, instruction: string) => void;
  onClose: () => void;
}

/**
 * AgentConfigModal Component.
 * @param {AgentConfigModalProps} props - Configuration and handlers.
 * @returns {JSX.Element | null} The modal UI, or null if configs are unavailable.
 */
export default function AgentConfigModal({ configs, onUpdate, onClose }: AgentConfigModalProps) {
  const [editingIdx, setEditingIdx] = useState(0);
  const safeConfigs = useMemo(() => (Array.isArray(configs) ? configs : []), [configs]);
  const currentCfg = useMemo(() => safeConfigs[editingIdx], [safeConfigs, editingIdx]);

  if (safeConfigs.length === 0 || !currentCfg || editingIdx >= safeConfigs.length) return null;

  const handleOutsideClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return (
    <div
      className="absolute inset-0 z-50 flex items-center justify-center bg-black/85"
      onClick={handleOutsideClick}
    >
      <div
        className="dalek-panel rounded-lg w-full max-w-2xl max-h-[80vh] mx-4 flex flex-col border"
        style={{ border: `1px solid ${COLORS.panelBorder}` }}
      >
        <div
          className="flex items-center justify-between px-4 py-3 flex-shrink-0 border-b"
          style={{ borderBottom: `1px solid ${COLORS.panelBorder}` }}
        >
          <div
            style={{
              fontFamily: 'var(--font-orbitron), sans-serif',
              fontSize: '11px',
              letterSpacing: '0.12em',
              color: COLORS.gold,
              fontWeight: 600,
            }}
          >
            <Settings size={12} className="inline mr-2" style={{ verticalAlign: 'middle' }} />
            AGENT PAYLOAD CONFIGURATION
          </div>
          <button
            onClick={onClose}
            className="transition-colors duration-200"
            style={{ color: COLORS.textMuted }}
            // Replaced inline hover styles with CSS/Tailwind if possible, maintaining essential logic here
          >
            <X size={14} />
          </button>
        </div>

        {/* Config Selector Panel */}
        <div className="flex gap-1 px-4 pt-3 flex-shrink-0">
          {configs.map((cfg, idx) => (
            <button
              key={cfg.id}
              onClick={() => setEditingIdx(idx)}
              className="px-3 py-1.5 transition-all duration-200 text-[9px] tracking-[0.08em] rounded"
              style={{
                fontFamily: 'var(--font-orbitron), sans-serif',
                fontSize: '9px',
                letterSpacing: '0.08em',
                color: editingIdx === idx ? cfg.color : COLORS.textMuted,
                background: editingIdx === idx ? `${cfg.color}10` : 'transparent',
                border: `1px solid ${editingIdx === idx ? `${cfg.color}40` : 'transparent'}`, 
              }}
            >
            </button>
          ))}
        </div>

        {/* Instruction Editor Area */}
        <div className="flex-1 min-h-0 px-4 py-3 flex flex-col">
          <div
            className="mb-2 flex items-center gap-2"
            style={{
              fontFamily: 'var(--font-orbitron), sans-serif',
              fontSize: '9px',
              letterSpacing: '0.1em',
              color: currentCfg.color,
            }}
          >
            {currentCfg.icon} {currentCfg.name} — SYSTEM INSTRUCTION
          </div>
          <textarea
            value={currentCfg.systemInstruction}
            onChange={(e) => onUpdate(editingIdx, e.target.value)}
            className="dalek-input flex-1 min-h-[200px] resize-none p-3 rounded"
            style={{
              fontFamily: 'var(--font-share-tech-mono), monospace',
              fontSize: '11px',
              lineHeight: 1.6,
            }}
          />
        </div>

        {/* Footer Actions */}
        <div
          className="flex justify-end px-4 py-3 flex-shrink-0 border-t"
          style={{ borderTop: `1px solid ${COLORS.panelBorder}` }}
        >
          <button
            onClick={onClose}
            className="dalek-btn dalek-btn-secondary px-4 py-2"
            style={{ fontSize: '10px' }}
          >
            DONE
          </button>
        </div>
      </div>
    </div>
  );
}