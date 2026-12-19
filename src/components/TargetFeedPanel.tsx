'use client';

import { motion, AnimatePresence } from 'framer-motion';
import MutationDiffView from '@/components/MutationDiffView';
import { COLORS } from '@/lib/constants';
import type { AgentVote, EvolutionLogEntry, GitHubFile, PendingMutation } from '@/lib/types';

interface TargetFeedPanelProps {
  activeTab: 'chat' | 'dashboard' | 'controls';
  pendingMutation: PendingMutation | null;
  setPendingMutation: React.Dispatch<React.SetStateAction<PendingMutation | null>>;
  debateVotes: AgentVote[];
  isLoading: boolean;
  onMutationDecision: (decision: 'approve' | 'approve-stage' | 'reject') => void;
  batchMode: boolean;
  batchQueue: GitHubFile[];
  batchProgress: number;
  mutationsApplied: number;
  scaanedFiles: GitHubFile[];
  selectedFileIndex: number;
  setSelectedFileIndex: (idx: number) => void;
  autoDebate: boolean;
  onProposeIndex: (idx: number) => void;
  onApplyCounterPatch?: (mutation: PendingMutation) => Promise<void> | void;
  addCaanMessage: (content: string) => void;
  addLogEntry: (type: EvolutionLogEntry['type'], description: string) => void;
}

export default function TargetFeedPanel({ activeTab, pendingMutation, setPendingMutation, debateVotes, isLoading, onMutationDecision, batchMode, batchQueue, batchProgress, mutationsApplied, scaanedFiles, selectedFileIndex, setSelectedFileIndex, autoDebate, onProposeIndex, onApplyCounterPatch, addCaanMessage, addLogEntry }: TargetFeedPanelProps) {

  return (
    <div
      className={`col-span-12 lg:col-span-5 flex flex-col lg:h-full lg:overflow-hidden ${ 
        activeTab === 'dashboard' ? 'flex' : 'hidden lg:flex' 
      }`} 
      style={{ 
        borderLeft: `1px solid ${COLORS.panelBorder}`,
        borderRight: `1px solid ${COLORS.panelBorder}`,
      }}
    >
      {pendingMutation ? (
        <div className="flex-1 overflow-y-auto dalek-scrollbar p-3">
          <div className="text-[10px] text-[#ffaa00] font-bold tracking-[0.15em] mb-2 font-sans uppercase">
            &#9673; DIFFERENCE MATRIX (ACTIVE MUTATION)
          </div>
          <MutationDiffView
            mutation={pendingMutation}
            onApprove={(mode) => onMutationDecision(mode === 'stage' ? 'approve-stage' : 'approve')}
            onReject={() => onMutationDecision('reject')}
            disabled={isLoading}
            onPathChange={(newPath) => {
              setPendingMutation((prev) => (prev ? { ...prev, filePath: newPath } : null));
            }}
            onBranchChange={(newBranch) => {
              setPendingMutation((prev) => (prev ? { ...prev, targetBranch: newBranch } : null));
            }}
            onApplyCounterPatch={
              onApplyCounterPatch
                ? async (m) => {
                    await onApplyCounterPatch(m);
                  }
                : undefined
            }
            debateVotes={debateVotes}
          />
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0 p-4 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-red-500 tracking-[0.18em] font-sans uppercase">
              &#9673; COGNITIVE GRID TARGETING FEED
            </span>
            {batchMode && (
              <span className="text-[9px] text-[#00ccff] font-bold tracking-wider font-mono bg-[#00ccff]/10 px-2 py-0.5 rounded border border-[#00ccff]/20 animate-pulse">
                AUTOMATION ACTIVE
              </span>
            )}
          </div>

          {batchMode && batchQueue.length > 0 && (
            <div className="p-4 bg-red-950/10 border border-red-900/15 rounded-lg space-y-3">
              <div className="flex items-center justify-between text-[11px] font-mono">
                <span className="text-gray-300 font-bold">
                  MUTATION EVOLVER: FILE {batchProgress + 1} OF {batchQueue.length}
                </span>
                <span className="text-[#00ccff] font-bold font-sans">
                  {Math.round((batchProgress / batchQueue.length) * 100)}% COMPLETE
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-[#111] overflow-hidden border border-white/[0.03]">
                <div
                  className="h-full rounded-full transition-all duration-500 bg-gradient-to-r from-[#00ccff] to-[#00ffcc]"
                  style={{
                    width: `${(batchProgress / batchQueue.length) * 100}%`,
                    boxShadow: '0 0 10px rgba(0, 204, 255, 0.4)',
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] font-mono text-gray-400">
                <span className="truncate max-w-[280px]">
                  Active: <span className="text-yellow-500">{batchQueue[batchProgress]?.path || '...'}</span>
                </span>
                <span className="text-green-500 font-sans font-bold">{mutationsApplied} COMMITS INJECTED</span>
              </div>
            </div>
          )}

          {scaanedFiles.length > 0 ? (
            <div className="flex-1 flex flex-col min-h-0 bg-[#040000] border border-red-900/10 rounded-lg p-3">
              <div className="flex items-center justify-between text-[9px] font-sans tracking-widest text-[#666] font-bold mb-3 uppercase">
                <span>Repository File Hierarchy ({scaanedFiles.length} files)</span>
                <span className="text-amber-500 bg-amber-500/5 px-2 py-0.5 border border-amber-900/25 rounded font-sans">
                  DIRECT INJECT PIPELINE READY
                </span>
              </div>

              <div className="flex-1 overflow-y-auto dalek-scrollbar space-y-1.5 pr-1">
                <AnimatePresence initial={false}>
                  {scaanedFiles.map((f, i) => {
                    const isSelected = selectedFileIndex === i;
                    const isEvolving = batchMode && i === batchProgress;
                    const isCompleted = i < batchProgress;

                    return (
                      <motion.button
                        key={f.path}
                        onClick={() => {
                          setSelectedFileIndex(i);
                          addCaanMessage(
                            `TARGET TARGETED: [${String(i + 1).padStart(2, '0')}] ${f.path}\n\nType a prompt to mutate this repository file directly.`
                          );
                          addLogEntry('SYSTEM', `Target selected: ${f.path}`);
                          if (autoDebate) {
                            onProposeIndex(i);
                          }
                        }}
                        type="button"
                        className="w-full text-left flex items-center justify-between px-3 py-2 rounded border transition-all duration-200 cursor-pointer"
                        style={{
                          background: isSelected
                            ? 'rgba(220, 38, 38, 0.08)'
                            : isEvolving
                              ? 'rgba(0, 204, 255, 0.04)'
                              : '#050303',
                          borderColor: isSelected
                            ? 'rgba(220, 38, 38, 0.35)'
                            : isEvolving
                              ? 'rgba(0, 204, 255, 0.3)'
                              : 'rgba(255, 255, 255, 0.03)',
                        }}
                        whileHover={{ scale: 1.01 }}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          {isCompleted ? (
                            <span className="text-[10px] text-green-400 font-bold font-mono">✓</span>
                          ) : isEvolving ? (
                            <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#00ccff] animate-ping" />
                          ) : isSelected ? (
                            <span className="text-[10px] text-[#ff2020] font-bold font-mono">▶</span>
                          ) : (
                            <span className="inline-block w-1.5 h-1.5 rounded-full bg-red-950" />
                          )}

                          <span className="text-[9px] text-[#666] font-bold font-mono">
                            [{String(i + 1).padStart(2, '0')}]
                          </span>

                          <div className="flex-1 min-w-0 flex flex-col">
                            <span className="truncate text-[10.5px] font-mono text-gray-200">
                              {f.path.split('/').pop()}
                            </span>
                            <span className="truncate text-[8px] font-mono text-gray-500">
                              {f.path.includes('/') ? f.path.substring(0, f.path.lastIndexOf('/')) : './'}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-4 text-right">
                          {isCompleted ? (
                            <span className="text-[8px] text-green-400 font-bold font-mono py-0.5 px-1.5 bg-green-500/5 rounded border border-green-500/10">
                              MUTATED
                            </span>
                          ) : isEvolving ? (
                            <span className="text-[8px] text-[#00ccff] font-bold font-mono py-0.5 px-1.5 bg-[#00ccff]/5 rounded border border-[#00ccff]/15">
                              EVOLVING
                            </span>
                          ) : (
                            <span className="text-[8px] text-gray-500 font-mono">QUEUED</span>
                          )}
                          <span className="text-[9px] text-gray-400 font-mono">
                            {(f.size / 1024).toFixed(1)}K
                          </span>
                        </div>
                      </motion.button>
                    );
                  })}
                </AnimatePresence>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-[#030000] border border-red-900/5 rounded-lg space-y-4">
              <div className="dalek-spinner">
                <div className="dalek-spinner-outer" />
                <div className="dalek-spinner-middle" />
                <div className="dalek-spinner-inner" />
              </div>
              <div className="text-xs font-mono text-gray-400 tracking-wider">
                RECONFIGURING SYSTEMS... CLICK RE-SCAN TO ACQUIRE FILES.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
