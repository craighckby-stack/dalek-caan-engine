'use client';

import { motion, AnimatePresence } from 'framer-motion';
import { Shield, X } from 'lucide-react';
import { COLORS } from '@/lib/constants';

interface SystemModalsProps {
  createFileModal: { isOpen: boolean; path: string; content: string };
  setCreateFileModal: React.Dispatch<React.SetStateAction<{ isOpen: boolean; path: string; content: string }>>;
  onCreateFileSubmit: () => void;
  deployRepoModal: { isOpen: boolean; repoName: string };
  setDeployRepoModal: React.Dispatch<React.SetStateAction<{ isOpen: boolean; repoName: string }>>;
  onDeployRepoSubmit: () => void;
  showStatsModal: boolean;
  setShowStatsModal: (open: boolean) => void;
  isLoading: boolean;
  mutationsApplied: number;
}

export default function SystemModals({
  createFileModal,
  setCreateFileModal,
  onCreateFileSubmit,
  deployRepoModal,
  setDeployRepoModal,
  onDeployRepoSubmit,
  showStatsModal,
  setShowStatsModal,
  isLoading,
  mutationsApplied,
}: SystemModalsProps) {
  return (
    <>
      <AnimatePresence>
        {createFileModal.isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-lg rounded-md border border-[#00ccff]/20 bg-[#020000] p-6 text-gray-200 shadow-[0_0_30px_rgba(0,204,255,0.15)] flex flex-col space-y-4"
            >
              <div className="flex justify-between items-center mb-2">
                <h2 className="text-sm font-bold text-[#00ccff] tracking-widest uppercase font-mono">Create New File</h2>
                <button
                  onClick={() => setCreateFileModal({ ...createFileModal, isOpen: false })}
                  className="text-gray-500 hover:text-white transition-colors"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-4">
                <div className="space-y-1">
                  <label className="text-[10px] text-gray-400 font-mono tracking-wider">RELATIVE FILE PATH</label>
                  <input
                    type="text"
                    placeholder="e.g. src/app/page.tsx or components/ui/Button.tsx"
                    value={createFileModal.path}
                    onChange={(e) => setCreateFileModal({ ...createFileModal, path: e.target.value })}
                    className="w-full bg-[#050000] border border-white/10 rounded px-3 py-2 text-sm text-cyan-50 font-mono focus:border-cyan-500/50 outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] text-gray-400 font-mono tracking-wider">INITIAL CONTENT</label>
                  <textarea
                    rows={8}
                    value={createFileModal.content}
                    onChange={(e) => setCreateFileModal({ ...createFileModal, content: e.target.value })}
                    className="w-full bg-[#050000] border border-white/10 rounded px-3 py-2 text-xs text-yellow-50 focus:border-cyan-500/50 outline-none font-mono dalek-scrollbar"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-white/5">
                <button
                  onClick={() => setCreateFileModal({ ...createFileModal, isOpen: false })}
                  className="px-4 py-2 text-xs font-mono text-gray-400 hover:text-white uppercase transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={onCreateFileSubmit}
                  disabled={!createFileModal.path || isLoading}
                  className="px-6 py-2 text-xs font-mono font-bold bg-[#00ccff]/10 text-[#00ccff] border border-[#00ccff]/30 rounded hover:bg-[#00ccff]/20 disabled:opacity-50 transition-all uppercase flex items-center gap-2"
                >
                  {isLoading ? 'Creating...' : 'Create File'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {deployRepoModal.isOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-md rounded-md border border-[#d4a017]/30 bg-[#020000] p-6 text-gray-200 shadow-[0_0_30px_rgba(212,160,23,0.15)] flex flex-col space-y-4"
            >
              <div className="flex justify-between items-center mb-2">
                <h2 className="text-sm font-bold text-[#d4a017] tracking-widest uppercase font-mono">Deploy New Repository</h2>
                <button
                  onClick={() => setDeployRepoModal((prev) => ({ ...prev, isOpen: false }))}
                  className="text-gray-500 hover:text-white transition-colors"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] text-gray-400 font-mono tracking-wider">TARGET REPOSITORY NAME</label>
                <input
                  type="text"
                  placeholder="my-evolved-project"
                  value={deployRepoModal.repoName}
                  onChange={(e) => setDeployRepoModal({ ...deployRepoModal, repoName: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && deployRepoModal.repoName.trim() && !isLoading) {
                      onDeployRepoSubmit();
                    }
                  }}
                  className="w-full bg-[#050000] border border-white/10 rounded px-3 py-2 text-sm text-amber-50 font-mono focus:border-[#d4a017]/50 outline-none"
                />
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-white/5">
                <button
                  onClick={() => setDeployRepoModal((prev) => ({ ...prev, isOpen: false }))}
                  className="px-4 py-2 text-xs font-mono text-gray-400 hover:text-white uppercase transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={onDeployRepoSubmit}
                  disabled={!deployRepoModal.repoName.trim() || isLoading}
                  className="px-6 py-2 text-xs font-mono font-bold bg-[#d4a017]/10 text-[#d4a017] border border-[#d4a017]/30 rounded hover:bg-[#d4a017]/20 disabled:opacity-50 transition-all uppercase flex items-center gap-2"
                >
                  {isLoading ? 'Deploying...' : 'Deploy Repo'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showStatsModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-4xl max-h-[85vh] overflow-y-auto rounded-md border border-[#ff2020]/20 bg-[#0d0000] p-6 text-gray-200 shadow-[0_0_50px_rgba(255,32,32,0.15)] flex flex-col"
            >
              <div className="flex items-center justify-between mb-6 pb-3 border-b border-[#ff2020]/15">
                <div className="flex items-center gap-3">
                  <Shield size={16} className="text-[#ff2020]" />
                  <span
                    style={{
                      fontFamily: 'var(--font-orbitron), sans-serif',
                      letterSpacing: '0.15em',
                      fontSize: '11px',
                    }}
                    className="text-[#ff2020] font-bold"
                  >
                    DARLEK CANN / ARCHITECTURAL DISTINCTIONS
                  </span>
                </div>
                <button
                  onClick={() => setShowStatsModal(false)}
                  className="px-2 py-1 text-[9px] rounded border border-white/10 hover:border-[#ff2020] hover:text-[#ff2020] cursor-pointer transition-colors animate-pulse"
                  style={{ fontFamily: 'var(--font-orbitron), sans-serif' }}
                >
                  [ CLOSE ESC ]
                </button>
              </div>

              <div className="flex-1 space-y-6">
                <div>
                  <h3
                    className="text-[10px] text-[#ffcc00] mb-2"
                    style={{ fontFamily: 'var(--font-orbitron), sans-serif', letterSpacing: '0.1em' }}
                  >
                    CONCEPTUAL PARADIGM
                  </h3>
                  <p className="text-[11px] text-gray-400 leading-relaxed font-mono">
                    <span className="text-[#ff2020]">DARLEK CANN</span> is an active closed-loop system rather than a passive text completion field. Instead of waiting for you to type code or comment blocks, it actively scans your repository&apos;s file paths, identifies technical debt, drafts the diff, evaluates safety vulnerabilities via automated multi-round debates, and awaits operator confirmation to commit and deploy directly.
                  </p>
                </div>

                <div>
                  <h3
                    className="text-[10px] text-[#ffcc00] mb-3"
                    style={{ fontFamily: 'var(--font-orbitron), sans-serif', letterSpacing: '0.1em' }}
                  >
                    FEATURE COMPARISON MATRIX
                  </h3>
                  <div className="overflow-x-auto border border-white/5 rounded bg-black/40">
                    <table className="w-full text-left border-collapse font-mono text-[10px]">
                      <thead>
                        <tr className="border-b border-white/10 bg-[#150000]">
                          <th className="p-3 text-gray-400 font-bold border-r border-white/5 w-1/4">FEATURE DIMENSION</th>
                          <th className="p-3 text-gray-400 font-bold border-r border-white/5 w-1/4">
                            STANDARD AI ASSISTANTS
                            <br />
                            <span className="text-[8px] text-gray-500">(e.g., Copilot, Cursor)</span>
                          </th>
                          <th className="p-3 text-gray-400 font-bold border-r border-white/5 w-1/4">
                            CORE AGENT FRAMEWORKS
                            <br />
                            <span className="text-[8px] text-gray-500">(e.g., AutoGen, CrewAI)</span>
                          </th>
                          <th className="p-3 text-cyan-400 font-bold w-1/4 bg-[#00ccff]/5">
                            DARLEK CANN
                            <br />
                            <span className="text-[8px] text-cyan-500/70">(Our Active System)</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5">
                        <tr>
                          <td className="p-3 font-semibold border-r border-white/5 text-gray-300">Execution Command</td>
                          <td className="p-3 text-gray-400 border-r border-white/5">Single developer acts as the compiler and sole decision maker.</td>
                          <td className="p-3 text-gray-400 border-r border-white/5">Agents complete tasks in hypothetical text loops; execution sandbox is isolated from real repos.</td>
                          <td className="p-3 text-cyan-400 bg-cyan-950/10 font-medium">
                            Self-Directed Git Pipeline: Runs mutations directly on Git, scans for tests, and submits actual commits back to the remote tree.
                          </td>
                        </tr>
                        <tr>
                          <td className="p-3 font-semibold border-r border-white/5 text-gray-300">Consensus Mechanism</td>
                          <td className="p-3 text-gray-400 border-r border-white/5">None. Single generative model prints text.</td>
                          <td className="p-3 text-gray-400 border-r border-white/5">Highly programmatic, rigid step-by-step state charts.</td>
                          <td className="p-3 text-cyan-400 bg-cyan-950/10 font-medium font-bold">
                            Game-Theoretic Debate: Multi-agent adversarial design (e.g., Security Specialist vs. Rapid Evolver) with configurable cycles to reach a consensus.
                          </td>
                        </tr>
                        <tr>
                          <td className="p-3 font-semibold border-r border-white/5 text-gray-300">Risk Safeguarding</td>
                          <td className="p-3 text-gray-400 border-r border-white/5">Dependent on the developer squinting at their screen to catch bugs.</td>
                          <td className="p-3 text-gray-400 border-r border-white/5">Often ignores downstream context or crashes in endless loops.</td>
                          <td className="p-3 text-cyan-400 bg-cyan-950/10 font-medium">
                            Active Saturation &amp; Risk Scores: Assigns measurable risk thresholds and allows automated or human-in-the-loop overrides.
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="pt-3 border-t border-white/5 space-y-2 text-[11px] font-mono text-gray-400">
                  <span className="text-[#ff9900] font-bold text-[10px]" style={{ fontFamily: 'var(--font-orbitron), sans-serif', letterSpacing: '0.05em' }}>
                    CONTRAST WITH ENTERPRISE BOTS
                  </span>
                  <p className="leading-relaxed">
                    Enterprise setups (like automated PR review bots such as Coderabbit or Mend) focus purely on passive analysis of PRs that humans already wrote. They do not proactively draft the evolutionary steps themselves. DARLEK CANN closes that loop by being both the generator (Mutation Engine) and the gatekeeper (Multi-Agent Debate Chamber).
                  </p>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <footer
        className="px-4 sm:px-6 py-2 flex items-center justify-between flex-shrink-0"
        style={{
          borderTop: '1px solid rgba(255, 32, 32, 0.1)',
          background: '#030000',
        }}
      >
        <div className="flex items-center gap-2">
          <Shield size={10} style={{ color: '#333' }} />
          <span
            style={{
              fontSize: '8px',
              color: COLORS.textMuted,
              fontFamily: 'var(--font-orbitron), sans-serif',
              letterSpacing: '0.1em',
            }}
          >
            DARLEK CANN v3.1
          </span>
          {mutationsApplied > 0 && (
            <span
              style={{
                fontSize: '8px',
                color: COLORS.green,
                fontFamily: 'var(--font-share-tech-mono), monospace',
              }}
            >
              · {mutationsApplied} mutations applied
            </span>
          )}
        </div>
        <div className="flex items-center gap-4">
          <span
            style={{
              fontSize: '8px',
              color: '#333',
              fontFamily: 'var(--font-share-tech-mono), monospace',
            }}
          >
            craighckby-stack © {new Date().getFullYear()}
          </span>
          <a
            href="https://github.com/craighckby-stack/darlek-cann/discussions"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 hover:text-[#00ccff] transition-colors"
            title="Help Wanted / Discussions"
            style={{
              fontSize: '8px',
              color: COLORS.textMuted,
              fontFamily: 'var(--font-orbitron), sans-serif',
              letterSpacing: '0.1em',
            }}
          >
            🤝 HELP WANTED
          </a>
          <a
            href="https://github.com/sponsors/craighckby-stack"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 hover:text-[#ff2020] transition-colors"
            title="Donate/Support Development"
            style={{
              fontSize: '8px',
              color: COLORS.textMuted,
              fontFamily: 'var(--font-orbitron), sans-serif',
              letterSpacing: '0.1em',
            }}
          >
            ☕ DONATE
          </a>
        </div>
      </footer>
    </>
  );
}
