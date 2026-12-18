'use client';

import { Shield, Zap, MessageSquare, Activity, Sliders, Settings } from 'lucide-react';
import { COLORS } from '@/lib/constants';
import type { PendingMutation } from '@/lib/types';

// Define reusable style constants for architectural robustness and style consolidation
const ORBITRON_FONT: React.CSSProperties['fontFamily'] = 'var(--font-orbitron), sans-serif';
const DARLEK_RED = COLORS.dalekRed;
const GOLD = COLORS.gold;
const TEXT_MUTED = COLORS.textMuted;
const CYAN = COLORS.cyan;

// Reusable style objects to eliminate inline style duplication
const headerTitleStyles = {
  fontFamily: ORBITRON_FONT,
  fontWeight: 800,
  fontSize: '14px',
  letterSpacing: '0.25em',
  color: DARLEK_RED,
};
const headerSubtitleStyles = {
  fontFamily: ORBITRON_FONT,
  fontWeight: 800,
  fontSize: '11px',
  letterSpacing: '0.15em',
  color: DARLEK_RED,
};
const mdHeaderStyle = {
  fontSize: '9px',
  color: GOLD,
  fontFamily: ORBITRON_FONT,
  letterSpacing: '0.12em',
};
const lgHeaderStyle = {
  fontSize: '9px',
  color: TEXT_MUTED,
  fontFamily: ORBITRON_FONT,
  letterSpacing: '0.1em',
};
const btnTextStyle = {
  fontSize: '8px',
  fontFamily: ORBITRON_FONT,
  letterSpacing: '0.05em',
};
const mobileTabTextStyle = {
  fontFamily: ORBITRON_FONT,
  letterSpacing: '0.05em',
};

interface HeaderBarProps {
  setupComplete: boolean;
  batchMode: boolean;
  batchProgress: number;
  batchQueueLength: number;
  mutationsApplied: number;
  pendingMutation: PendingMutation | null;
  overallHealth: 'healthy' | 'warning' | 'critical';
  activeTab: 'chat' | 'dashboard' | 'controls';
  onTabChange: (tab: 'chat' | 'dashboard' | 'controls') => void;
  onOpenStatsModal: () => void;
  onReconfigure: () => void;
}

/** Architectural contract for HeaderBar within HeaderBar.tsx. */
export default function HeaderBar({
  setupComplete,
  batchMode,
  batchProgress,
  batchQueueLength,
  mutationsApplied,
  pendingMutation,
  overallHealth,
  activeTab,
  onTabChange,
  onOpenStatsModal,
  onReconfigure,
}: HeaderBarProps) {
  return (
    <>
      <header
        className="relative flex items-center justify-between px-4 sm:px-6 py-2.5 flex-shrink-0"
        style={{
          borderBottom: '1px solid rgba(255, 32, 32, 0.15)',
          background: 'linear-gradient(180deg, #0d0000 0%, #050000 80%, transparent 100%)',
          height: '48px',
        }}
      >
        <div className="flex items-center gap-3 sm:gap-4">
          <div className="flex items-center gap-2">
            <Shield size={16} style={{ color: DARLEK_RED }} className="flex-shrink-0" />
            <h1
              className="title-glow hidden sm:block"
              style={headerTitleStyles}
            >
              DARLEK CANN
            </h1>
            <span
              className="sm:hidden"
              style={headerSubtitleStyles}
            >
              DARLEK CANN
            </span>
          </div>
          <span
            className="hidden md:block"
            style={mdHeaderStyle}
          >
            v3.1
          </span>
          <span
            className="hidden lg:block"
            style={lgHeaderStyle}
          >
            · INELASTIC NIHILIST ENGINE
          </span>
        </div>

        <div className="flex items-center gap-3 sm:gap-4">
          {batchMode && (
            <div className="flex items-center gap-1.5">
              <div className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#00ccff' }} />
              <span
                style={{
                  fontSize: '8px',
                  color: '#00ccff',
                  fontFamily: ORBITRON_FONT,
                  letterSpacing: '0.08em',
                }}
              >
                BATCH {batchProgress}/{batchQueueLength}
              </span>
            </div>
          )}
          {mutationsApplied > 0 && (
            <div className="hidden sm:flex items-center gap-1.5">
              <Zap size={10} style={{ color: COLORS.green }} />
              <span
                style={{
                  fontSize: '8px',
                  color: COLORS.green,
                  fontFamily: ORBITRON_FONT,
                  letterSpacing: '0.08em',
                }}
              >
                {mutationsApplied} MUTATED
              </span>
            </div>
          )}
          {pendingMutation && (
            <div className="flex items-center gap-1.5">
              <div className="w-1.5 h-1.5 rounded-full pulse-gold" style={{ background: GOLD }} />
              <span
                style={{
                  fontSize: '8px',
                  color: GOLD,
                  fontFamily: ORBITRON_FONT,
                  letterSpacing: '0.08em',
                }}
              >
                PENDING
              </span>
            </div>
          )}
          <div className="hidden md:flex items-center gap-2">
            <Zap size={11} style={{ color: GOLD }} />
            <span
              style={{
                fontSize: '8px',
                color: GOLD,
                fontFamily: ORBITRON_FONT,
                letterSpacing: '0.1em',
              }}
            >
              TIMELINE: ALPHA
            </span>
          </div>
          <button
            onClick={onOpenStatsModal}
            className="flex items-center gap-1.5 px-2 py-0.5 rounded border border-[#ff2020]/30 hover:border-[#ff2020] bg-red-950/20 text-gray-300 hover:text-white cursor-pointer transition-colors"
            title="Compare DARLEK CANN with other agents"
            style={btnTextStyle}
          >
            <Activity size={10} className="text-red-500 animate-pulse" />
            <span>DIFFERENTIALS</span>
          </button>
          {setupComplete && (
            <button
              id="reconfigure-button"
              onClick={onReconfigure}
              className="flex items-center gap-1.5 px-2 py-0.5 rounded border border-[#00ffcc]/30 hover:border-[#00ffcc] bg-cyan-950/20 text-cyan-400 hover:text-white cursor-pointer transition-colors"
              title="Change Personal Access Token, profile owner, target repo, or branch"
              style={btnTextStyle}
            >
              <Settings size={10} className="text-[#00ffcc]" />
              <span>SET TOKEN / CONFIGURE</span>
            </button>
          )}
          <div className="flex items-center gap-2">
            <div
              className={`w-2 h-2 rounded-full ${setupComplete ? 'pulse-cyan' : 'pulse-red'}`}
              style={{
                background: setupComplete ? CYAN : DARLEK_RED,
              }}
            />
            <span
              style={{
                fontSize: '8px',
                color: setupComplete ? CYAN : DARLEK_RED,
                fontFamily: ORBITRON_FONT,
                letterSpacing: '0.1em',
              }}
            >
              {setupComplete ? 'OPERATIONAL' : 'SETUP MODE'}
            </span>
          </div>
        </div>
      </header>

      {setupComplete && (
        <div
          className="lg:hidden flex items-center justify-around border-b border-[rgba(255,32,32,0.15)] bg-[#0a0000] px-2 py-1 flex-shrink-0"
          style={{ height: '42px' }}
        >
          <button
            onClick={() => onTabChange('chat')}
            type="button"
            className={`flex items-center gap-1.5 px-3 py-1 rounded text-[11px] transition-all duration-300 ${
              activeTab === 'chat'
                ? 'text-[#ff2020] bg-[rgba(255,32,32,0.1)] border border-[rgba(255,32,32,0.3)] shadow-[0_0_8px_rgba(255,32,32,0.15)] font-bold'
                : 'text-gray-400 border border-transparent hover:text-gray-200'
            }`}
            style={mobileTabTextStyle}
          >
            <MessageSquare size={13} className={activeTab === 'chat' ? 'text-[#ff2020]' : 'text-gray-400'} />
            <span>CHAT</span>
            {pendingMutation && <span className="w-1.5 h-1.5 rounded-full bg-[#ffaa00] animate-pulse" />}
          </button>

          <button
            onClick={() => onTabChange('dashboard')}
            type="button"
            className={`flex items-center gap-1.5 px-3 py-1 rounded text-[11px] transition-all duration-300 ${
              activeTab === 'dashboard'
                ? 'text-[#ffaa00] bg-[rgba(255,170,0,0.1)] border border-[rgba(255,170,0,0.25)] shadow-[0_0_8px_rgba(255,170,0,0.15)] font-bold'
                : 'text-gray-400 border border-transparent hover:text-gray-200'
            }`}
            style={mobileTabTextStyle}
          >
            <Activity size={13} className={activeTab === 'dashboard' ? 'text-[#ffaa00]' : 'text-gray-400'} />
            <span>DASHBOARD</span>
            {overallHealth !== 'healthy' && (
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  overallHealth === 'critical' ? 'bg-[#ff2020]' : 'bg-[#ffaa00]'
                } animate-pulse`}
              />
            )}
          </button>

          <button
            onClick={() => onTabChange('controls')}
            type="button"
            className={`flex items-center gap-1.5 px-3 py-1 rounded text-[11px] transition-all duration-300 ${
              activeTab === 'controls'
                ? 'text-[#00ffcc] bg-[rgba(0,255,204,0.1)] border border-[rgba(0,255,204,0.3)] shadow-[0_0_8px_rgba(0,255,204,0.15)] font-bold'
                : 'text-gray-400 border border-transparent hover:text-gray-200'
            }`}
            style={mobileTabTextStyle}
          >
            <Sliders size={13} className={activeTab === 'controls' ? 'text-[#00ffcc]' : 'text-gray-400'} />
            <span>CONTROLS</span>
            {batchMode && <span className="w-1.5 h-1.5 rounded-full bg-[#00ccff] animate-pulse" />}
          </button>
        </div>
      )}
    </>
  );
}