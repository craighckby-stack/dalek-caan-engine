'use client';

import { motion } from 'framer-motion';
import { Shield, Zap, Sliders, X } from 'lucide-react';
import { COLORS } from '@/lib/constants';
import type { EvolutionLogEntry, GitHubFile, SystemState } from '@/lib/types';
import LlmManufacturersSection from './LlmManufacturersSection';

export interface UserRepoSummary {
  id: string;
  owner: string;
  name: string;
  fullName: string;
  defaultBranch: string;
  language: string | null;
  isGlobalSiphon: boolean;
}

interface SetupPortalProps {
  // State & Metadata
  systemState: SystemState;
  scannedFiles: GitHubFile[];
  allUserRepositories: UserRepoSummary[];
  setupError: string | null;
  // Inputs
  tokenInput: string;
  ownerInput: string;
  repoInput: string;
  branchInput: string;
  // Controls
  // Controls
  setupTesting: boolean;
  creatingNewRepo: boolean;
  reposLoading: boolean;
  // Handlers
  setSystemState: React.Dispatch<React.SetStateAction<SystemState>>;
  setTokenInput: (val: string) => void;
  setOwnerInput: (val: string) => void;
  setRepoInput: (val: string) => void;
  setBranchInput: (val: string) => void;
  setSetupError: (val: string | null) => void;
  // Handlers
  onFetchReposWithToken: (customToken?: string) => void;
  onUpdateKey: (key: string, value: string) => void;
  onTestConnection: (provider: string, key: string) => void;
  onCreateNewRepoAndBackup: () => void;
  onAutoStart: () => void;
  addLogEntry: (type: EvolutionLogEntry['type'], description: string) => void;
}

export default function SetupPortal({
  systemState,
  setSystemState,
  scannedFiles,
  tokenInput,
  setTokenInput,
  ownerInput,
  setOwnerInput,
  repoInput,
  setRepoInput,
  branchInput,
  setBranchInput,
  setupError,
  setSetupError,
  setupTesting,
  creatingNewRepo,
  reposLoading,
  allUserRepositories,
  onFetchReposWithToken,
  onUpdateKey,
  onTestConnection,
  onCreateNewRepoAndBackup,
  onAutoStart,
  addLogEntry,
}: SetupPortalProps) {
  const canDismiss = Boolean(
    systemState.apiKeys.github ||
      systemState.connectionStatus.github === 'connected' ||
      scannedFiles.length > 0
  );

  return (
    <div
      className="min-h-screen w-screen overflow-y-auto relative flex items-center justify-center scanline-overlay grid-overlay vignette radial-bg px-4 py-8"
      style={{ background: COLORS.pureBlack }}
    >
      <motion.div
        initial={{ opacity: 0, y: 15 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-xl p-8 rounded-lg dalek-panel border border-red-900/30 shadow-[0_0_50px_rgba(220,38,38,0.05)] relative overflow-hidden"
      >
        <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-[#DC2626] to-transparent animate-pulse" />

        {canDismiss && (
          <button
            onClick={() => {
              setSystemState((prev) => ({ ...prev, setupComplete: true }));
              setSetupError(null);
              addLogEntry('SYSTEM', 'Setup dialog dismissed by operator.');
            }}
            className="absolute top-4 right-4 text-gray-500 hover:text-white transition-colors cursor-pointer p-1 rounded hover:bg-neutral-900/40 border border-transparent hover:border-neutral-800/30 active:scale-95"
            title="Cancel / Return to Dashboard"
            type="button"
            id="close-setup-button"
          >
            <X size={16} />
          </button>
        )}

        <div className="text-center mb-8">
          <div className="flex items-center justify-center gap-2.5 mb-2">
            <Shield size={22} className="text-[#DC2626] animate-pulse" />
            <h2 className="text-2xl font-black tracking-[0.25em] text-[#DC2626] title-glow font-sans">
              DALEK CAAN
            </h2>
          </div>
          <div className="text-[10px] tracking-[0.18em] text-amber-500 font-sans font-bold uppercase mb-4">
            COGNITIVE EVOLUTIONARY COMMAND REACTOR
          </div>
          <p className="text-xs text-gray-400 max-w-md mx-auto leading-relaxed font-mono">
            Provide connection credentials to authorize direct-repository evolutionary scans, multi-agent debates, and automatic code commit operations.
          </p>
        </div>

        <div className="space-y-5">
          <div>
            <label className="block text-[9px] tracking-wider text-gray-400 font-sans uppercase mb-1.5 font-bold flex items-center justify-between">
              <span>Personal Access Token (GitHub PAT)</span>
              <span className={`text-[8px] font-normal ${systemState.connectionStatus.github === 'connected' ? 'text-[#00ffcc]' : 'text-amber-500'}`}>
                {systemState.connectionStatus.github === 'connected' ? 'CONNECTED (SERVER VAULT)' : 'REQUIRED'}
              </span>
            </label>
            <div className="relative">
              <input
                type="password"
                placeholder={
                  systemState.connectionStatus.github === 'connected'
                    ? '•••••••••••••••• (stored in server vault — paste to replace)'
                    : 'ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
                }
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                className="w-full pl-9 pr-3 py-2 text-xs text-red-100 bg-[#060000] border border-red-900/20 rounded font-mono focus:border-red-500/60 focus:ring-1 focus:ring-red-500/30 focus:outline-none transition-all duration-200"
              />
              <div className="absolute left-3 top-2.5 text-red-800">
                <Shield size={12} />
              </div>
            </div>
            <div className="mt-1 flex items-center justify-between text-[8px] text-gray-500 font-mono">
              <span>Credentials encrypted in server AES-256-GCM vault.</span>
              {reposLoading ? (
                <span className="text-cyan-400 animate-pulse flex items-center gap-1 font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-ping" />
                  LOADING PORTFOLIOS...
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => onFetchReposWithToken()}
                  className="text-[#00ffcc] hover:underline cursor-pointer bg-transparent border-0 outline-none p-0 inline-flex items-center gap-1 font-bold tracking-wider"
                >
                  ⟳ SYNC REPOSITORIES
                </button>
              )}
            </div>
          </div>

          {allUserRepositories.length > 0 && (
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              className="bg-[#050505] border border-neutral-900 p-3 rounded space-y-2"
            >
              <label className="block text-[9px] tracking-wider text-[#00ffcc] font-sans uppercase font-bold flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#00ffcc] animate-pulse" />
                📦 SELECT KNOWN PORTFOLIO REPOSITORY
              </label>
              <select
                onChange={(e) => {
                  if (!e.target.value) return;
                  const selectedRepo = allUserRepositories.find((r) => r.fullName === e.target.value);
                  if (selectedRepo) {
                    setOwnerInput(selectedRepo.owner || '');
                    setRepoInput(selectedRepo.name || '');
                    setBranchInput(selectedRepo.defaultBranch || 'main');
                    addLogEntry('CONNECT', `Selected repository configuration: ${selectedRepo.fullName || ''}`);
                  }
                }}
                className="w-full px-2 py-1.5 text-xs text-slate-300 bg-[#060000] border border-neutral-900 rounded font-mono focus:outline-none focus:border-cyan-500/60"
                defaultValue=""
              >
                <option value="">-- PICK FROM REPOSITORIES --</option>
                <optgroup label="YOUR GITHUB PORTFOLIO">
                  {allUserRepositories
                    .filter((r) => !r.isGlobalSiphon)
                    .map((r) => (
                      <option key={r.id} value={r.fullName}>
                        {r.fullName} ({r.language || 'Hybrid'})
                      </option>
                    ))}
                </optgroup>
                <optgroup label="GLOBAL SIPHONED ARCHITECTURES">
                  {allUserRepositories
                    .filter((r) => r.isGlobalSiphon)
                    .map((r) => (
                      <option key={`global-${r.id}`} value={r.fullName}>
                        {r.fullName} ({r.language || 'Hybrid'})
                      </option>
                    ))}
                </optgroup>
              </select>
            </motion.div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-[9px] tracking-wider text-gray-500 font-sans uppercase mb-1.5 font-bold">
                Organization / Profile
              </label>
              <input
                type="text"
                value={ownerInput}
                onChange={(e) => setOwnerInput(e.target.value)}
                className="w-full px-3 py-2 text-xs text-gray-200 bg-[#060000] border border-red-900/20 rounded font-mono focus:border-red-500/60 focus:outline-none transition-all duration-200"
              />
            </div>
            <div>
              <label className="block text-[9px] tracking-wider text-gray-500 font-sans uppercase mb-1.5 font-bold">
                Repository Name
              </label>
              <input
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                className="w-full px-3 py-2 text-xs text-gray-200 bg-[#060000] border border-red-900/20 rounded font-mono focus:border-red-500/60 focus:outline-none transition-all duration-200"
                placeholder="e.g. Jesus-Chess-Evolved"
              />
            </div>
            <div>
              <label className="block text-[9px] tracking-wider text-gray-500 font-sans uppercase mb-1.5 font-bold">
                Target Branch
              </label>
              <input
                type="text"
                value={branchInput}
                onChange={(e) => setBranchInput(e.target.value)}
                className="w-full px-3 py-2 text-xs text-gray-200 bg-[#060000] border border-red-900/20 rounded font-mono focus:border-red-500/60 focus:outline-none transition-all duration-200"
              />
            </div>
          </div>

          <div className="bg-[#050805] border border-[#76b900]/25 p-3 rounded space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-[9px] tracking-wider text-[#9ae600] font-sans uppercase font-bold">
                NVIDIA NIM LLM (OPTIONAL PRIMARY ENGINE)
              </label>
              <span className="text-[8px] font-mono text-gray-400">
                {systemState.connectionStatus.nvidia === 'connected' ? 'CONNECTED' : 'FALLBACK READY'}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="password"
                placeholder="nvapi-... (or use server secret)"
                value={systemState.apiKeys.nvidia || ''}
                onChange={(e) => onUpdateKey('nvidia', e.target.value)}
                className="sm:col-span-2 px-3 py-1.5 text-xs text-gray-200 bg-[#060000] border border-white/10 rounded font-mono focus:border-[#76b900]/60 focus:outline-none"
              />
              <div className="flex gap-1.5">
                <input
                  type="text"
                  placeholder="poolside/laguna-xs-2.1"
                  value={systemState.apiKeys.nvidiaModel || 'poolside/laguna-xs-2.1'}
                  onChange={(e) => onUpdateKey('nvidiaModel', e.target.value)}
                  className="flex-1 min-w-0 px-2 py-1.5 text-[10px] text-gray-200 bg-[#060000] border border-white/10 rounded font-mono focus:border-[#76b900]/60 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => onTestConnection('nvidia', systemState.apiKeys.nvidia || '')}
                  disabled={systemState.connectionStatus.nvidia === 'testing'}
                  className="px-2.5 py-1.5 rounded text-[9px] font-bold font-mono bg-[#76b900]/15 text-[#9ae600] border border-[#76b900]/40 hover:border-[#9ae600] cursor-pointer disabled:opacity-40"
                >
                  {systemState.connectionStatus.nvidia === 'testing' ? '...' : 'TEST'}
                </button>
              </div>
            </div>
          </div>

          <LlmManufacturersSection
            systemState={systemState}
            setSystemState={setSystemState}
            onStatusLog={(msg, isError) => addLogEntry(isError ? 'ERROR' : 'CONNECT', msg)}
          />

          {(tokenInput.trim() || systemState.connectionStatus.github === 'connected') && repoInput.trim() && (
            <motion.div
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              className="bg-[#110101]/60 border border-red-950/40 p-4 rounded-lg space-y-3"
            >
              <div className="flex items-center gap-2">
                <Sliders size={13} className="text-yellow-500 animate-pulse" />
                <h3 className="text-[10px] tracking-wider text-yellow-500 font-sans uppercase font-bold">
                  ✨ DATABASE OVERDRIVE: AUTO-CREATE NEW REPO & BACKUP
                </h3>
              </div>
              <p className="text-[10px] text-gray-400 font-mono leading-relaxed">
                To back up to a brand new repository, type a unique name in <strong>Repository Name</strong> above. Hit below to auto-provision that repository on GitHub and commit a fresh system backup.
              </p>
              <button
                onClick={onCreateNewRepoAndBackup}
                disabled={creatingNewRepo || setupTesting}
                type="button"
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded text-[10px] font-sans font-bold tracking-[0.15em] bg-gradient-to-r from-amber-600/30 to-amber-800/30 hover:from-amber-600/50 hover:to-amber-800/60 border border-amber-500/30 hover:border-amber-400 text-amber-200 hover:text-white transition-all cursor-pointer uppercase disabled:opacity-40 disabled:pointer-events-none active:scale-98"
                id="create-new-repo-backup-btn"
              >
                {creatingNewRepo ? (
                  <>
                    <div className="w-3 h-3 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                    <span>DEPLOYING CYBER CORES TO GITHUB...</span>
                  </>
                ) : (
                  <>
                    <Shield size={12} />
                    <span>CREATE NEW PORTFOLIO REPO & BACKUP NOW</span>
                  </>
                )}
              </button>
            </motion.div>
          )}

          {setupError && (
            <motion.div
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-3 bg-red-950/20 border border-red-900/30 text-xs text-red-400 rounded flex items-start gap-2.5 font-mono"
            >
              <div className="w-1.5 h-1.5 rounded-full bg-red-500 animate-ping mt-1" />
              <div>
                <div className="font-bold text-[10px] tracking-wider text-red-300">INITIALIZATION FAULT DETECTED:</div>
                <div className="text-[10px] mt-0.5 leading-relaxed uppercase">{setupError}</div>
              </div>
            </motion.div>
          )}

          <button
            onClick={onAutoStart}
            disabled={setupTesting}
            type="button"
            className="w-full flex items-center justify-center gap-2 py-3 rounded text-xs font-sans font-bold tracking-[0.15em] bg-gradient-to-r from-red-600 to-red-800 hover:from-red-500 hover:to-red-700 text-white shadow-[0_0_20px_rgba(220,38,38,0.2)] hover:shadow-[0_0_35px_rgba(220,38,38,0.4)] hover:scale-[1.01] active:scale-100 disabled:opacity-50 disabled:pointer-events-none transition-all duration-200 cursor-pointer border border-red-500/30 uppercase"
          >
            {setupTesting ? (
              <>
                <div className="w-3 h-3 border-2 border-red-100 border-t-transparent rounded-full animate-spin" />
                <span>SYNCHRONIZING ACCESS SYSTEM...</span>
              </>
            ) : (
              <>
                <Zap size={14} className="animate-pulse" />
                <span>LAUNCH AUTONOMOUS PIPELINE CYCLES</span>
              </>
            )}
          </button>

          {canDismiss && (
            <button
              type="button"
              onClick={() => {
                setSystemState((prev) => ({ ...prev, setupComplete: true }));
                setSetupError(null);
                addLogEntry('SYSTEM', 'Setup dialog dismissed by operator.');
              }}
              className="w-full py-2.5 rounded text-[10px] font-sans font-bold tracking-[0.15em] border border-white/10 hover:border-white/30 text-gray-400 hover:text-white transition-all cursor-pointer uppercase flex items-center justify-center gap-1.5 active:scale-98"
              id="cancel-setup-button"
            >
              <X size={12} />
              <span>CANCEL / RETURN TO REACTOR</span>
            </button>
          )}
        </div>
      </motion.div>
    </div>
  );
}
