'use client';

import { Loader2, GitBranch, RefreshCw } from 'lucide-react';
import type { SystemState, BranchInfo } from '@/lib/types';
import { COLORS, SETUP_STEPS } from '@/lib/constants';
import LlmManufacturersSection from '../LlmManufacturersSection';

interface ChatSetupStepsProps {
  systemState: SystemState;
  setSystemState?: React.Dispatch<React.SetStateAction<SystemState>>;
  onSendMessage: (content: string) => void;
  onTestConnection: (provider: string, key: string) => void;
  onUpdateKey: (key: string, value: string) => void;
  onUpdateRepoConfig: (field: 'owner' | 'repo' | 'branch', value: string) => void;
  branches: BranchInfo[];
  branchesLoading: boolean;
  onFetchBranches: () => void;
}

function getStatusText(status: string): string {
  switch (status) {
    case 'testing': return 'TESTING...';
    case 'connected': return 'ONLINE';
    case 'error': return 'FAILED';
    default: return 'IDLE';
  }
}

export default function ChatSetupSteps({
  systemState,
  setSystemState,
  onSendMessage,
  onTestConnection,
  onUpdateKey,
  onUpdateRepoConfig,
  branches,
  branchesLoading,
  onFetchBranches,
}: ChatSetupStepsProps) {
  const currentStep = systemState?.currentStep || 0;
  const setupStep = currentStep < SETUP_STEPS.length ? SETUP_STEPS[currentStep] : null;

  if (!setupStep || systemState.setupComplete) return null;

  const stepId = setupStep.id;

  const handleBranchSelect = (branchName: string) => {
    onUpdateRepoConfig('branch', branchName);
    onSendMessage(`branch: ${branchName}`);
  };

  if (stepId === 'repo') {
    return (
      <div className="space-y-3 p-4 flex-shrink-0" style={{ borderTop: `1px solid ${COLORS.panelBorder}` }}>
        <input
          type="text"
          placeholder={setupStep.placeholder}
          defaultValue="craighckby-stack/dalek-caan-engine"
          className="dalek-input w-full px-4 py-3 text-sm"
          onChange={(e) => {
            const raw = e.target.value
              .trim()
              .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
              .replace(/\.git$/i, '')
              .replace(/^\/+|\/+$/g, '');
            const parts = raw.split('/').filter(Boolean);
            onUpdateRepoConfig('owner', (parts[0] || '').trim());
            onUpdateRepoConfig('repo', (parts[1] || '').trim());
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && systemState.repoConfig.owner && systemState.repoConfig.repo) {
              onSendMessage(`repo: ${systemState.repoConfig.owner}/${systemState.repoConfig.repo}`);
            }
          }}
        />
        <button
          onClick={() => {
            if (systemState.repoConfig.owner && systemState.repoConfig.repo) {
              onSendMessage(`repo: ${systemState.repoConfig.owner}/${systemState.repoConfig.repo}`);
            }
          }}
          disabled={!systemState.repoConfig.owner || !systemState.repoConfig.repo}
          className="dalek-btn dalek-btn-primary px-6 py-2 text-xs w-full"
        >
          SET TARGET REPOSITORY
        </button>
      </div>
    );
  }

  if (stepId === 'branch') {
    return (
      <div className="space-y-3 p-4 flex-shrink-0" style={{ borderTop: `1px solid ${COLORS.panelBorder}` }}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <GitBranch size={14} style={{ color: COLORS.gold }} />
            <span
              style={{
                fontFamily: 'var(--font-orbitron), sans-serif',
                fontSize: '10px',
                letterSpacing: '0.1em',
                color: COLORS.gold,
              }}
            >
              SELECT BRANCH
            </span>
          </div>
          <button
            onClick={onFetchBranches}
            disabled={branchesLoading}
            className="flex items-center gap-1.5 px-2 py-1 rounded text-xs transition-all"
            style={{
              color: COLORS.cyan,
              background: 'rgba(0, 255, 204, 0.05)',
              border: '1px solid rgba(0, 255, 204, 0.15)',
              cursor: branchesLoading ? 'not-allowed' : 'pointer',
              opacity: branchesLoading ? 0.5 : 1,
            }}
            title="Refresh branch list"
          >
            <RefreshCw size={11} className={branchesLoading ? 'animate-spin' : ''} />
            REFRESH
          </button>
        </div>

        {branchesLoading ? (
          <div className="flex items-center justify-center gap-2 py-4">
            <Loader2 size={14} className="animate-spin" style={{ color: COLORS.dalekRed }} />
            <span style={{ color: COLORS.textMuted, fontSize: '11px', fontFamily: 'var(--font-share-tech-mono), monospace' }}>
              Scanning branches...
            </span>
          </div>
        ) : branches.length > 0 ? (
          <div className="space-y-1.5 max-h-40 overflow-y-auto dalek-scrollbar pr-1">
            {branches.map((branch) => (
              <button
                key={branch.name}
                onClick={() => handleBranchSelect(branch.name)}
                className="w-full text-left px-3 py-2.5 rounded flex items-center justify-between group transition-all"
                style={{
                  background:
                    systemState.repoConfig.branch === branch.name
                      ? 'rgba(185, 28, 28, 0.15)'
                      : 'rgba(20, 10, 10, 0.6)',
                  border: `1px solid ${
                    systemState.repoConfig.branch === branch.name
                      ? 'rgba(185, 28, 28, 0.4)'
                      : 'rgba(185, 28, 28, 0.1)'
                  }`,
                  cursor: 'pointer',
                }}
              >
                <div className="flex items-center gap-2">
                  <GitBranch
                    size={12}
                    style={{
                      color: branch.default
                        ? COLORS.gold
                        : systemState.repoConfig.branch === branch.name
                          ? COLORS.dalekRed
                          : COLORS.textMuted,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: 'var(--font-share-tech-mono), monospace',
                      fontSize: '12px',
                      color: '#ffffff',
                    }}
                  >
                    {branch.name}
                  </span>
                </div>
                {branch.default && (
                  <span
                    style={{
                      fontFamily: 'var(--font-orbitron), sans-serif',
                      fontSize: '8px',
                      letterSpacing: '0.08em',
                      color: COLORS.gold,
                      background: 'rgba(212, 160, 23, 0.1)',
                      border: '1px solid rgba(212, 160, 23, 0.2)',
                      padding: '1px 6px',
                      borderRadius: '2px',
                    }}
                  >
                    DEFAULT
                  </span>
                )}
                {systemState.repoConfig.branch === branch.name && !branch.default && (
                  <span
                    style={{
                      fontFamily: 'var(--font-orbitron), sans-serif',
                      fontSize: '8px',
                      letterSpacing: '0.08em',
                      color: COLORS.dalekRed,
                      background: 'rgba(185, 28, 28, 0.1)',
                      border: '1px solid rgba(185, 28, 28, 0.2)',
                      padding: '1px 6px',
                      borderRadius: '2px',
                    }}
                  >
                    SELECTED
                  </span>
                )}
              </button>
            ))}
          </div>
        ) : (
          <div className="text-center py-3">
            <span style={{ color: COLORS.textMuted, fontSize: '11px', fontFamily: 'var(--font-share-tech-mono), monospace' }}>
              No branches found. Check repository access.
            </span>
          </div>
        )}

        <div className="pt-2" style={{ borderTop: `1px solid ${COLORS.panelBorder}` }}>
          <span style={{ color: COLORS.textMuted, fontSize: '9px', fontFamily: 'var(--font-orbitron), sans-serif', letterSpacing: '0.1em' }}>
            OR ENTER CUSTOM BRANCH:
          </span>
          <div className="flex items-center gap-2 mt-1.5">
            <input
              type="text"
              placeholder="branch name..."
              defaultValue="main"
              className="dalek-input flex-1 px-3 py-2 text-xs"
              onChange={(e) => onUpdateRepoConfig('branch', e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  onSendMessage(`branch: ${e.currentTarget.value || 'main'}`);
                }
              }}
            />
            <button
              onClick={() => onSendMessage(`branch: ${systemState?.repoConfig?.branch || 'main'}`)}
              className="dalek-btn dalek-btn-primary px-3 py-2 text-xs"
            >
              SET
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (stepId === 'github') {
    const currentValue = systemState.apiKeys.github;
    const status = systemState.connectionStatus.github;

    return (
      <div className="space-y-3 p-4 flex-shrink-0" style={{ borderTop: `1px solid ${COLORS.panelBorder}` }}>
        <div
          className="px-3 py-2 rounded text-xs mb-2"
          style={{
            color: COLORS.cyan,
            background: 'rgba(0, 255, 204, 0.03)',
            border: '1px solid rgba(0, 255, 204, 0.1)',
          }}
        >
          Configure GitHub PAT below, or resolve from server vault / environment.
        </div>
        <div className="flex items-center gap-2">
          <input
            type="password"
            placeholder={status === 'connected' ? 'Server secret/vault active (optional override)' : setupStep.placeholder}
            className="dalek-input flex-1 px-4 py-3 text-sm"
            value={currentValue}
            onChange={(e) => onUpdateKey('github', e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                onTestConnection('github', currentValue);
              }
            }}
          />
          <button
            onClick={() => onTestConnection('github', currentValue)}
            disabled={status === 'testing'}
            className="dalek-btn dalek-btn-primary px-4 py-3 text-xs whitespace-nowrap"
          >
            {status === 'testing' ? (
              <span className="flex items-center gap-1">
                <Loader2 size={12} className="animate-spin" />
                TESTING
              </span>
            ) : (
              <span>CONNECT</span>
            )}
          </button>
        </div>
        {status !== 'idle' && (
          <div
            className="px-3 py-2 rounded text-xs"
            style={{
              color: status === 'connected' ? COLORS.cyan : COLORS.dalekRed,
              background: status === 'connected' ? 'rgba(0, 255, 204, 0.05)' : 'rgba(255, 32, 32, 0.05)',
              border: `1px solid ${status === 'connected' ? 'rgba(0, 255, 204, 0.1)' : 'rgba(255, 32, 32, 0.1)'}`,
            }}
          >
            {getStatusText(status)} — GitHub {status === 'connected' ? 'connected.' : 'connection failed. Try again.'}
          </div>
        )}
        {status === 'connected' && (
          <button
            onClick={() => onSendMessage('github: configured')}
            className="dalek-btn dalek-btn-secondary px-4 py-2 text-xs w-full"
          >
            CONTINUE
          </button>
        )}
      </div>
    );
  }

  if (stepId === 'llm-keys') {
    const nvidiaStatus = systemState.connectionStatus.nvidia || 'idle';
    const nvidiaKey = systemState.apiKeys.nvidia || '';
    const nvidiaModel = systemState.apiKeys.nvidiaModel || 'poolside/laguna-xs-2.1';
    const geminiStatus = systemState.connectionStatus.gemini || 'idle';
    const isGeoblocked = systemState.geminiGeoblocked === true;

    return (
      <div className="space-y-3 p-4 flex-shrink-0" style={{ borderTop: `1px solid ${COLORS.panelBorder}` }}>
        <div
          className="px-3 py-2 rounded text-xs mb-2"
          style={{
            color: nvidiaStatus === 'connected' || geminiStatus === 'connected' ? COLORS.green : COLORS.gold,
            background:
              nvidiaStatus === 'connected' || geminiStatus === 'connected'
                ? 'rgba(0, 255, 136, 0.05)'
                : 'rgba(212, 160, 23, 0.05)',
            border: `1px solid ${
              nvidiaStatus === 'connected' || geminiStatus === 'connected'
                ? 'rgba(0, 255, 136, 0.1)'
                : 'rgba(212, 160, 23, 0.1)'
            }`,
          }}
        >
          {nvidiaStatus === 'connected'
            ? `NVIDIA NIM connected (${nvidiaModel}) — Gemini fallback ready.`
            : geminiStatus === 'connected'
              ? 'Gemini server fallback connected (gemini-4-hydrogen → gemini-3.5-flash-lite).'
              : isGeoblocked
                ? 'Gemini geoblocked in current region. Configure NVIDIA NIM primary key.'
                : 'Configure NVIDIA NIM (primary) or verify server Gemini credentials.'}
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span
              style={{
                fontFamily: 'var(--font-orbitron), sans-serif',
                fontSize: '9px',
                letterSpacing: '0.1em',
                color: '#76b900',
              }}
            >
              NVIDIA NIM API KEY (PRIMARY WHEN SET)
            </span>
            {nvidiaStatus === 'connected' && (
              <span style={{ fontSize: '8px', color: COLORS.green, fontFamily: 'var(--font-share-tech-mono), monospace' }}>
                ONLINE
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <input
              type="password"
              placeholder="nvapi-... (optional)"
              className="dalek-input flex-1 px-3 py-2 text-xs"
              value={nvidiaKey}
              onChange={(e) => onUpdateKey('nvidia', e.target.value)}
            />
            <button
              onClick={() => onTestConnection('nvidia', nvidiaKey)}
              disabled={nvidiaStatus === 'testing' || !nvidiaKey.trim()}
              className="px-3 py-2 text-xs transition-all whitespace-nowrap"
              style={{
                color: '#76b900',
                background: 'rgba(118, 185, 0, 0.08)',
                border: '1px solid rgba(118, 185, 0, 0.3)',
                cursor: nvidiaStatus !== 'testing' && nvidiaKey.trim() ? 'pointer' : 'not-allowed',
                opacity: nvidiaStatus !== 'testing' && nvidiaKey.trim() ? 1 : 0.4,
                fontFamily: 'var(--font-orbitron), sans-serif',
                fontSize: '8px',
                letterSpacing: '0.08em',
              }}
            >
              {nvidiaStatus === 'testing' ? 'TESTING' : nvidiaStatus === 'connected' ? 'RE-TEST' : 'TEST'}
            </button>
          </div>
          <input
            type="text"
            placeholder="poolside/laguna-xs-2.1"
            className="dalek-input w-full px-3 py-1.5 text-[11px]"
            value={nvidiaModel}
            onChange={(e) => onUpdateKey('nvidiaModel', e.target.value)}
          />
        </div>

        {setSystemState && (
          <LlmManufacturersSection
            systemState={systemState}
            setSystemState={setSystemState}
            compact
          />
        )}

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span
              style={{
                fontFamily: 'var(--font-orbitron), sans-serif',
                fontSize: '9px',
                letterSpacing: '0.1em',
                color: '#4285f4',
              }}
            >
              GEMINI FALLBACK (SERVER ENVIRONMENT)
            </span>
            {geminiStatus === 'connected' && (
              <span
                style={{
                  fontSize: '8px',
                  color: COLORS.green,
                  fontFamily: 'var(--font-share-tech-mono), monospace',
                }}
              >
                ONLINE
              </span>
            )}
          </div>
          <div
            className="flex items-center justify-between gap-2 px-3 py-2 rounded"
            style={{
              background: 'rgba(66, 133, 244, 0.05)',
              border: `1px solid ${geminiStatus === 'connected' ? `${COLORS.green}30` : 'rgba(66, 133, 244, 0.2)'}`,
            }}
          >
            <span style={{ fontSize: '11px', color: COLORS.textMuted, fontFamily: 'var(--font-share-tech-mono), monospace' }}>
              gemini-4-hydrogen → gemini-3.5-flash-lite
            </span>
            <button
              onClick={() => onTestConnection('gemini', '')}
              disabled={geminiStatus === 'testing'}
              className="px-3 py-1.5 text-xs transition-all whitespace-nowrap"
              style={{
                color: '#4285f4',
                background: 'rgba(66, 133, 244, 0.1)',
                border: '1px solid rgba(66, 133, 244, 0.3)',
                cursor: geminiStatus !== 'testing' ? 'pointer' : 'not-allowed',
                opacity: geminiStatus !== 'testing' ? 1 : 0.4,
                fontFamily: 'var(--font-orbitron), sans-serif',
                fontSize: '8px',
                letterSpacing: '0.08em',
              }}
            >
              {geminiStatus === 'testing' ? (
                <span className="flex items-center gap-1">
                  <Loader2 size={10} className="animate-spin" />
                  TEST
                </span>
              ) : geminiStatus === 'connected' ? (
                'RE-TEST'
              ) : (
                'TEST SERVER'
              )}
            </button>
          </div>
          {geminiStatus === 'error' && !isGeoblocked && (
            <div className="px-2 py-1 rounded text-xs" style={{ color: COLORS.dalekRed, fontSize: '9px' }}>
              Server GEMINI_API_KEY not configured or unreachable.
            </div>
          )}
          {isGeoblocked && geminiStatus === 'error' && (
            <div className="px-2 py-1 rounded text-xs" style={{ color: COLORS.gold, fontSize: '9px' }}>
              Region blocked. Configure NVIDIA NIM or continue with GitHub tools.
            </div>
          )}
        </div>

        <button
          onClick={() => onSendMessage('skip')}
          className="dalek-btn dalek-btn-secondary px-6 py-2 text-xs w-full mt-2"
        >
          CONTINUE WITH CONFIGURED ENGINES
        </button>
      </div>
    );
  }

  return null;
}
