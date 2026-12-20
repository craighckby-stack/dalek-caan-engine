'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import ChatPanel from '@/components/ChatPanel';
import DashboardPanel from '@/components/DashboardPanel';
import QuickActions from '@/components/QuickActions';
import AgentOrchestra from '@/components/AgentOrchestra';
import SetupPortal, { type UserRepoSummary } from '@/components/SetupPortal';
import HeaderBar from '@/components/HeaderBar';
import TargetFeedPanel from '@/components/TargetFeedPanel';
import SystemModals from '@/components/SystemModals';
import { DEFAULT_PROMPTS } from '@/lib/default-prompts';
import { createMessage, createLogEntry } from '@/lib/page-utils';
import { useSetupHandlers } from '@/hooks/useSetupHandlers';
import { useMutationFlow } from '@/hooks/useMutationFlow';
import { useQuickActions } from '@/hooks/useQuickActions';
import { useChatCommands } from '@/hooks/useChatCommands';
import type {
  Message,
  SystemState,
  EvolutionLogEntry,
  GitHubFile,
  DebateAgent,
  PendingMutation,
  AgentVote,
  RejectionMemory,
  BranchInfo,
  WenDisruptionCategory,
  MutationTargetMode,
  LlmProviderId,
} from '@/lib/types';
import { COLORS, INTRO_MESSAGES, DEFAULT_DEBATE_AGENTS } from '@/lib/constants';

export default function Home() {
  // ── Core state ──
  const [messages, setMessages] = useState<Message[]>([]);
  const [systemState, setSystemState] = useState<SystemState>({
    setupComplete: false,
    currentStep: 0,
    connectionStatus: { github: 'idle' as const, gemini: 'idle' as const, nvidia: 'idle' as const },
    apiKeys: { github: '', nvidiaModel: 'poolside/laguna-xs-2.1' },
    repoConfig: { owner: 'craighckby-stack', repo: 'dalek-caan-engine', branch: 'main' },
    evolutionCycle: 0,
    saturation: {
      structuralChange: 0,
      semanticSaturation: 0,
      velocity: 0,
      identityPreservation: 1,
      capabilityAlignment: 0,
      crossFileImpact: 0,
    },
    sessionStart: new Date(),
  });
  const [isLoading, setIsLoading] = useState(false);
  const [logEntries, setLogEntries] = useState<EvolutionLogEntry[]>([]);
  const [overallHealth, setOverallHealth] = useState<'healthy' | 'warning' | 'critical'>('healthy');
  const [scannedFiles, setScannedFiles] = useState<GitHubFile[]>([]);

  // ── Boot sequence ──
  const [booting, setBooting] = useState(true);
  const [bootText, setBootText] = useState('');

  // ── Debate state ──
  const [debateAgents, setDebateAgents] = useState<DebateAgent[]>([...DEFAULT_DEBATE_AGENTS]);
  const [debateTopic, setDebateTopic] = useState('');
  const [debateActive, setDebateActive] = useState(false);
  const [debateVotes, setDebateVotes] = useState<AgentVote[]>([]);
  const [debateConsensus, setDebateConsensus] = useState<string>('');
  const [debateConsensusCoefficient, setDebateConsensusCoefficient] = useState<number | null>(null);
  const [debateCognitiveFriction, setDebateCognitiveFriction] = useState<number | null>(null);
  const [debateEpistemicRuling, setDebateEpistemicRuling] = useState<string>('');

  // ── Mutation state ──
  const [pendingMutation, setPendingMutation] = useState<PendingMutation | null>(null);
  const [mutationsApplied, setMutationsApplied] = useState(0);
  const [rejectionMemory, setRejectionMemory] = useState<RejectionMemory[]>([]);
  const [historyRefreshTrigger, setHistoryRefreshTrigger] = useState(0);

  // ── File selection ──
  const [selectedFileIndex, setSelectedFileIndex] = useState<number>(-1);

  // ── Operation statuses ──
  const [pushStatus, setPushStatus] = useState<'idle' | 'pushing' | 'success' | 'error'>('idle');
  const [deployStatus, setDeployStatus] = useState<'idle' | 'deploying' | 'success' | 'error'>('idle');
  const [rebootStatus, setRebootStatus] = useState<'idle' | 'rebooting' | 'success' | 'error'>('idle');
  const [undoStatus, setUndoStatus] = useState<'idle' | 'undoing' | 'success' | 'error'>('idle');
  const [bulkCommitStatus, setBulkCommitStatus] = useState<'idle' | 'committing' | 'success' | 'error'>('idle');

  // ── Batch mode ──
  const [batchMode, setBatchMode] = useState(false);
  const [batchQueue, setBatchQueue] = useState<GitHubFile[]>([]);
  const [batchProgress, setBatchProgress] = useState(0);
  const [autoApprove, setAutoApprove] = useState(false);
  const [autoApproveRisk, setAutoApproveRisk] = useState<'low' | 'medium' | 'high' | 'hallucinate'>('high');
  const [hallucinationLevel, setHallucinationLevel] = useState(50);
  const [backupToBranch, setBackupToBranch] = useState(false);
  const [autoDebate, setAutoDebate] = useState(true);
  const [bypassV1Gates, setBypassV1Gates] = useState(false);
  const [wenAdversarial, setWenAdversarial] = useState(false);
  const [wenVector, setWenVector] = useState<'auto' | WenDisruptionCategory>('auto');
  const [mutationTargetMode, setMutationTargetMode] = useState<MutationTargetMode>('siphon-self');
  const [hazardRefreshTrigger, setHazardRefreshTrigger] = useState(0);
  const [cycleAmount, setCycleAmount] = useState(1);
  const [lazyAssPendingStart, setLazyAssPendingStart] = useState(false);
  const [showStatsModal, setShowStatsModal] = useState(false);

  // ── Enhancement Repositories & Branches ──
  const [allUserRepositories, setAllUserRepositories] = useState<UserRepoSummary[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [branches, setBranches] = useState<BranchInfo[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(false);

  // ── BRAIN session & Agent Orchestra & Navigation ──
  const [brainSessionId, setBrainSessionId] = useState<string>('');
  const [orchestraActive, setOrchestraActive] = useState(false);
  const [activeTab, setActiveTab] = useState<'chat' | 'dashboard' | 'controls'>('chat');
  const [customPrompts, setCustomPrompts] = useState(DEFAULT_PROMPTS);

  // ── Auto setup & Modal states ──
  const [tokenInput, setTokenInput] = useState('');
  const [ownerInput, setOwnerInput] = useState('craighckby-stack');
  const [repoInput, setRepoInput] = useState('dalek-caan-engine');
  const [branchInput, setBranchInput] = useState('main');
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupTesting, setSetupTesting] = useState(false);
  const [creatingNewRepo, setCreatingNewRepo] = useState(false);
  const [createFileModal, setCreateFileModal] = useState<{ isOpen: boolean; path: string; content: string }>({
    isOpen: false,
    path: '',
    content: '// New file',
  });
  const [deployRepoModal, setDeployRepoModal] = useState<{ isOpen: boolean; repoName: string }>({
    isOpen: false,
    repoName: 'my-evolved-project',
  });

  // ── Refs ──
  const quickActionRef = useRef<((action: string, overrideFileIndex?: number) => Promise<void>) | undefined>(undefined);
  const rebootOverlayRef = useRef<HTMLDivElement>(null);
  const lastSuggestionRef = useRef<number>(0);
  const autoApproveRef = useRef<boolean>(autoApprove);
  const autoApproveRiskRef = useRef<'low' | 'medium' | 'high' | 'hallucinate'>(autoApproveRisk);
  const autoDebateRef = useRef<boolean>(autoDebate);
  const bypassV1GatesRef = useRef<boolean>(bypassV1Gates);
  const wenAdversarialRef = useRef<boolean>(wenAdversarial);
  const wenVectorRef = useRef<'auto' | WenDisruptionCategory>(wenVector);
  const mutationTargetModeRef = useRef<MutationTargetMode>(mutationTargetMode);
  const backupToBranchRef = useRef<boolean>(backupToBranch);
  const autoDecisionInFlightRef = useRef<boolean>(false);
  const autoApproveAttemptedKeyRef = useRef<string | null>(null);
  const branchesAttemptedKeyRef = useRef<string>('');
  const reposAttemptedKeyRef = useRef<string>('');
  const hasHydratedRef = useRef<boolean>(false);

  // ─────────────────────────────────────────────
  // HYDRATION & PERSISTENCE EFFECTS
  // ─────────────────────────────────────────────

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const savedState = localStorage.getItem('dalek_caan_system_state');
        if (savedState) {
          const parsed = JSON.parse(savedState);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const apiKeys =
              parsed.apiKeys && typeof parsed.apiKeys === 'object'
                ? (parsed.apiKeys as Record<string, unknown>)
                : {};
            const legacySecrets: Record<string, string> = {};

            if (typeof apiKeys.github === 'string' && apiKeys.github.trim()) {
              legacySecrets.github = apiKeys.github.trim();
            }
            if (typeof apiKeys.nvidia === 'string' && apiKeys.nvidia.trim()) {
              legacySecrets.nvidia = apiKeys.nvidia.trim();
            }
            if (typeof apiKeys.gemini === 'string' && apiKeys.gemini.trim()) {
              legacySecrets.gemini = apiKeys.gemini.trim();
            }
            if (typeof apiKeys.nvidiaModel === 'string' && apiKeys.nvidiaModel.trim()) {
              legacySecrets.nvidiaModel = apiKeys.nvidiaModel.trim();
            }

            if (Object.keys(legacySecrets).length > 0) {
              fetch('/api/vault', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'save', secrets: legacySecrets }),
              }).catch(() => {});
            }

            const parsedRepo =
              parsed.repoConfig && typeof parsed.repoConfig === 'object'
                ? (parsed.repoConfig as Record<string, unknown>)
                : {};
            const parsedConn =
              parsed.connectionStatus && typeof parsed.connectionStatus === 'object'
                ? (parsed.connectionStatus as Record<string, unknown>)
                : {};
            const parsedSat =
              parsed.saturation && typeof parsed.saturation === 'object'
                ? (parsed.saturation as Record<string, unknown>)
                : {};
            const parsedDate =
              typeof parsed.sessionStart === 'string' || typeof parsed.sessionStart === 'number'
                ? new Date(parsed.sessionStart)
                : null;

            setSystemState((prev) => ({
              ...prev,
              setupComplete: typeof parsed.setupComplete === 'boolean' ? parsed.setupComplete : prev.setupComplete,
              currentStep:
                typeof parsed.currentStep === 'number' && Number.isFinite(parsed.currentStep)
                  ? parsed.currentStep
                  : prev.currentStep,
              evolutionCycle:
                typeof parsed.evolutionCycle === 'number' && Number.isFinite(parsed.evolutionCycle)
                  ? parsed.evolutionCycle
                  : prev.evolutionCycle,
              geminiGeoblocked:
                typeof parsed.geminiGeoblocked === 'boolean' ? parsed.geminiGeoblocked : prev.geminiGeoblocked,
              repoConfig: {
                owner: typeof parsedRepo.owner === 'string' && parsedRepo.owner.trim() ? parsedRepo.owner : prev.repoConfig.owner,
                repo: typeof parsedRepo.repo === 'string' && parsedRepo.repo.trim() ? parsedRepo.repo : prev.repoConfig.repo,
                branch: typeof parsedRepo.branch === 'string' && parsedRepo.branch.trim() ? parsedRepo.branch : prev.repoConfig.branch,
              },
              connectionStatus: {
                github:
                  parsedConn.github === 'connected' || parsedConn.github === 'error' || parsedConn.github === 'idle'
                    ? parsedConn.github
                    : prev.connectionStatus.github,
                gemini:
                  parsedConn.gemini === 'connected' || parsedConn.gemini === 'error' || parsedConn.gemini === 'idle'
                    ? parsedConn.gemini
                    : prev.connectionStatus.gemini,
                nvidia:
                  parsedConn.nvidia === 'connected' || parsedConn.nvidia === 'error' || parsedConn.nvidia === 'idle'
                    ? parsedConn.nvidia
                    : prev.connectionStatus.nvidia,
              },
              saturation: {
                structuralChange:
                  typeof parsedSat.structuralChange === 'number' && Number.isFinite(parsedSat.structuralChange)
                    ? parsedSat.structuralChange
                    : prev.saturation.structuralChange,
                semanticSaturation:
                  typeof parsedSat.semanticSaturation === 'number' && Number.isFinite(parsedSat.semanticSaturation)
                    ? parsedSat.semanticSaturation
                    : prev.saturation.semanticSaturation,
                velocity:
                  typeof parsedSat.velocity === 'number' && Number.isFinite(parsedSat.velocity)
                    ? parsedSat.velocity
                    : prev.saturation.velocity,
                identityPreservation:
                  typeof parsedSat.identityPreservation === 'number' && Number.isFinite(parsedSat.identityPreservation)
                    ? parsedSat.identityPreservation
                    : prev.saturation.identityPreservation,
                capabilityAlignment:
                  typeof parsedSat.capabilityAlignment === 'number' && Number.isFinite(parsedSat.capabilityAlignment)
                    ? parsedSat.capabilityAlignment
                    : prev.saturation.capabilityAlignment,
                crossFileImpact:
                  typeof parsedSat.crossFileImpact === 'number' && Number.isFinite(parsedSat.crossFileImpact)
                    ? parsedSat.crossFileImpact
                    : prev.saturation.crossFileImpact,
              },
              apiKeys: {
                ...prev.apiKeys,
                github: typeof apiKeys.github === 'string' && apiKeys.github.trim() ? apiKeys.github.trim() : prev.apiKeys.github,
                nvidia: typeof apiKeys.nvidia === 'string' && apiKeys.nvidia.trim() ? apiKeys.nvidia.trim() : prev.apiKeys.nvidia,
                gemini: typeof apiKeys.gemini === 'string' && apiKeys.gemini.trim() ? apiKeys.gemini.trim() : prev.apiKeys.gemini,
                nvidiaModel:
                  typeof apiKeys.nvidiaModel === 'string' && apiKeys.nvidiaModel.trim()
                    ? apiKeys.nvidiaModel.trim()
                    : prev.apiKeys.nvidiaModel,
              },
              sessionStart: parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : prev.sessionStart,
            }));
          }
        }

        fetch('/api/vault')
          .then((res) => (res.ok ? res.json() : null))
          .then((vaultData) => {
            const v = vaultData?.vault;
            if (!v) return;
            setSystemState((prev) => {
              const hasMemoryGithub = Boolean(prev.apiKeys.github.trim());
              const hasMemoryNvidia = Boolean(prev.apiKeys.nvidia?.trim());
              const hasMemoryGemini = Boolean(prev.apiKeys.gemini?.trim());
              const providerStatuses: Partial<Record<LlmProviderId, 'idle' | 'testing' | 'connected' | 'error'>> = {
                ...(prev.connectionStatus.providers || {}),
              };
              if (Array.isArray(v.configuredProviders)) {
                for (const pid of v.configuredProviders as LlmProviderId[]) {
                  providerStatuses[pid] = 'connected';
                }
              }
              return {
                ...prev,
                connectionStatus: {
                  ...prev.connectionStatus,
                  github: v.github || hasMemoryGithub ? 'connected' : 'idle',
                  nvidia: v.nvidia || hasMemoryNvidia ? 'connected' : 'idle',
                  gemini: v.gemini || hasMemoryGemini ? 'connected' : 'idle',
                  providers: providerStatuses,
                },
                apiKeys: {
                  ...prev.apiKeys,
                  nvidiaModel: v.nvidiaModel || prev.apiKeys.nvidiaModel,
                  primaryProvider: v.primaryProvider || prev.apiKeys.primaryProvider,
                  providerModels: {
                    ...(prev.apiKeys.providerModels || {}),
                    ...(v.providerModels || {}),
                  },
                  customBaseUrl: v.customBaseUrl || prev.apiKeys.customBaseUrl,
                },
              };
            });
          })
          .catch(() => {});

        const savedHallucination = localStorage.getItem('dalek_caan_hallucination_level');
        if (savedHallucination !== null) {
          const lvl = Number(savedHallucination);
          if (Number.isFinite(lvl)) {
            setHallucinationLevel(Math.max(0, Math.min(100, Math.round(lvl))));
          }
        }

        const savedAutoApprove = localStorage.getItem('dalek_caan_auto_approve');
        if (savedAutoApprove === 'true' || savedAutoApprove === 'false') {
          const enabled = savedAutoApprove === 'true';
          autoApproveRef.current = enabled;
          setAutoApprove(enabled);
        }

        const savedAutoApproveRisk = localStorage.getItem('dalek_caan_auto_approve_risk');
        if (
          savedAutoApproveRisk === 'low' ||
          savedAutoApproveRisk === 'medium' ||
          savedAutoApproveRisk === 'high' ||
          savedAutoApproveRisk === 'hallucinate'
        ) {
          autoApproveRiskRef.current = savedAutoApproveRisk;
          setAutoApproveRisk(savedAutoApproveRisk);
        }

        const savedAutoDebate = localStorage.getItem('dalek_caan_auto_debate');
        if (savedAutoDebate === 'true' || savedAutoDebate === 'false') {
          const enabled = savedAutoDebate === 'true';
          autoDebateRef.current = enabled;
          setAutoDebate(enabled);
        }

        const savedBackupBranch = localStorage.getItem('dalek_caan_backup_to_branch');
        if (savedBackupBranch === 'true' || savedBackupBranch === 'false') {
          const enabled = savedBackupBranch === 'true';
          backupToBranchRef.current = enabled;
          setBackupToBranch(enabled);
        }

        const savedBypassV1 = localStorage.getItem('dalek_caan_bypass_v1_gates');
        if (savedBypassV1 === 'true' || savedBypassV1 === 'false') {
          const enabled = savedBypassV1 === 'true';
          bypassV1GatesRef.current = enabled;
          setBypassV1Gates(enabled);
        }

        const savedWenAdv = localStorage.getItem('dalek_caan_wen_adversarial');
        if (savedWenAdv === 'true' || savedWenAdv === 'false') {
          const enabled = savedWenAdv === 'true';
          wenAdversarialRef.current = enabled;
          setWenAdversarial(enabled);
        }

        const savedWenVec = localStorage.getItem('dalek_caan_wen_vector');
        if (
          savedWenVec === 'auto' ||
          savedWenVec === 'reward-hacking' ||
          savedWenVec === 'resource-seeking' ||
          savedWenVec === 'replication'
        ) {
          wenVectorRef.current = savedWenVec;
          setWenVector(savedWenVec);
        }

        const savedMutationTargetMode = localStorage.getItem('dalek_caan_mutation_target_mode');
        if (savedMutationTargetMode === 'siphon-self' || savedMutationTargetMode === 'mutate-target') {
          mutationTargetModeRef.current = savedMutationTargetMode;
          setMutationTargetMode(savedMutationTargetMode);
        }

        const savedMutations = localStorage.getItem('dalek_caan_mutations_applied');
        if (savedMutations !== null) {
          const count = Number(savedMutations);
          if (Number.isFinite(count) && count >= 0) {
            setMutationsApplied(count);
          }
        }

        const savedFiles = localStorage.getItem('dalek_caan_scanned_files');
        if (savedFiles) {
          const parsedFiles = JSON.parse(savedFiles);
          if (Array.isArray(parsedFiles)) {
            setScannedFiles(parsedFiles.filter((f) => f && typeof f.path === 'string'));
          }
        }

        const savedFileIdx = localStorage.getItem('dalek_caan_selected_file_index');
        if (savedFileIdx !== null) {
          const idx = Number(savedFileIdx);
          if (Number.isFinite(idx) && idx >= -1) {
            setSelectedFileIndex(idx);
          }
        }

        const savedPrompts = localStorage.getItem('dalek_caan_custom_prompts');
        if (savedPrompts) {
          const parsedPrompts = JSON.parse(savedPrompts);
          if (parsedPrompts && typeof parsedPrompts === 'object' && !Array.isArray(parsedPrompts)) {
            setCustomPrompts((prev) => ({
              ...prev,
              ...parsedPrompts,
            }));
          }
        }
      } catch (e) {
        console.warn('Failed to hydrate state from localStorage:', e);
      } finally {
        hasHydratedRef.current = true;
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (systemState.apiKeys.github) setTokenInput(systemState.apiKeys.github);
      if (systemState.repoConfig.owner) setOwnerInput(systemState.repoConfig.owner);
      if (systemState.repoConfig.repo) setRepoInput(systemState.repoConfig.repo);
      if (systemState.repoConfig.branch) setBranchInput(systemState.repoConfig.branch);
    }, 0);
    return () => clearTimeout(timer);
  }, [
    systemState.apiKeys.github,
    systemState.repoConfig.owner,
    systemState.repoConfig.repo,
    systemState.repoConfig.branch,
  ]);

  useEffect(() => {
    if (!hasHydratedRef.current) return;
    try {
      // Only sanitize sensitive fields, retaining other state integrity (no keys in localStorage)
      const { apiKeys, ...safeState } = systemState;
      const sanitizedState: SystemState = {
        ...safeState,
        apiKeys: {
          github: '',
          nvidia: '',
          gemini: '',
          nvidiaModel: apiKeys.nvidiaModel,
          primaryProvider: apiKeys.primaryProvider,
          providerModels: apiKeys.providerModels,
          customBaseUrl: apiKeys.customBaseUrl,
        },
      };
      localStorage.setItem('dalek_caan_system_state', JSON.stringify(sanitizedState));
    } catch (e) {
      console.error('Failed to sanitize state for storage:', e);
    }
  }, [systemState]);

  useEffect(() => {
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_hallucination_level', String(hallucinationLevel));
    } catch {
      // Ignore
    }
  }, [hallucinationLevel]);

  useEffect(() => {
    autoApproveRef.current = autoApprove;
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_auto_approve', String(autoApprove));
    } catch {
      // Ignore
    }
  }, [autoApprove]);

  useEffect(() => {
    autoApproveRiskRef.current = autoApproveRisk;
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_auto_approve_risk', autoApproveRisk);
    } catch {
      // Ignore
    }
  }, [autoApproveRisk]);

  useEffect(() => {
    autoDebateRef.current = autoDebate;
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_auto_debate', String(autoDebate));
    } catch {
      // Ignore
    }
  }, [autoDebate]);

  useEffect(() => {
    backupToBranchRef.current = backupToBranch;
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_backup_to_branch', String(backupToBranch));
    } catch {
      // Ignore
    }
  }, [backupToBranch]);

  useEffect(() => {
    bypassV1GatesRef.current = bypassV1Gates;
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_bypass_v1_gates', String(bypassV1Gates));
    } catch {
      // Ignore
    }
  }, [bypassV1Gates]);

  useEffect(() => {
    wenAdversarialRef.current = wenAdversarial;
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_wen_adversarial', String(wenAdversarial));
    } catch {
      // Ignore
    }
  }, [wenAdversarial]);

  useEffect(() => {
    wenVectorRef.current = wenVector;
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_wen_vector', wenVector);
    } catch {
      // Ignore
    }
  }, [wenVector]);

  useEffect(() => {
    mutationTargetModeRef.current = mutationTargetMode;
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_mutation_target_mode', mutationTargetMode);
    } catch {
      // Ignore
    }
  }, [mutationTargetMode]);

  useEffect(() => {
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_mutations_applied', String(mutationsApplied));
    } catch {
      // Ignore
    }
  }, [mutationsApplied]);

  useEffect(() => {
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_scanned_files', JSON.stringify(scannedFiles));
    } catch {
      // Ignore
    }
  }, [scannedFiles]);

  useEffect(() => {
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_selected_file_index', String(selectedFileIndex));
    } catch {
      // Ignore
    }
  }, [selectedFileIndex]);

  useEffect(() => {
    if (!hasHydratedRef.current) return;
    try {
      localStorage.setItem('dalek_caan_custom_prompts', JSON.stringify(customPrompts));
    } catch {
      // Ignore
    }
  }, [customPrompts]);

  // ─────────────────────────────────────────────
  // BOOT, BRAIN INIT & PROACTIVE TIMERS
  // ─────────────────────────────────────────────

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/brain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'get-active-session' }),
        });
        const data = await res.json();

        if (data.success && data.session?.id) {
          setBrainSessionId(data.session.id);
          const logMsg = `BRAIN reconnected to session ${data.session.id.slice(0, 8)}... (${data.session.mutationsApplied} mutations, ${data.session.mutationsRejected} rejections)`;
          setLogEntries((prev) => [createLogEntry('SYSTEM', logMsg), ...prev].slice(0, 20));
        } else {
          const createRes = await fetch('/api/brain', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'create-session', branch: 'ALPHA' }),
          });
          const createData = await createRes.json();
          if (createData.success && createData.session?.id) {
            setBrainSessionId(createData.session.id);
          }
        }
      } catch {
        // BRAIN persistence is optional
      }
    })();
  }, []);

  useEffect(() => {
    const bootSequence = [
      { text: '╔══════════════════════════════════════╗', delay: 0 },
      { text: '║  DALEK CAAN v3.1', delay: 50 },
      { text: '║  Dalek Brain Engine · Online', delay: 100 },
      { text: '╚══════════════════════════════════════╝', delay: 150 },
    ];

    const timeouts: ReturnType<typeof setTimeout>[] = [];

    bootSequence.forEach(({ text, delay }) => {
      const t = setTimeout(() => {
        setBootText((prev) => (delay === 0 ? text + '\n' : prev + text + '\n'));
      }, 300 + delay);
      timeouts.push(t);
    });

    const mainTimeout = setTimeout(() => {
      setBooting(false);
      INTRO_MESSAGES.forEach((msg, i) => {
        const subT = setTimeout(() => {
          setMessages((prev) => [...prev, createMessage(msg.role, msg.content)]);
        }, i * 300);
        timeouts.push(subT);
      });
      setLogEntries([createLogEntry('SYSTEM', 'DALEK CAAN v3.1 online.')]);
    }, 2000);
    timeouts.push(mainTimeout);

    return () => {
      timeouts.forEach((t) => clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    const now = Date.now();
    if (now - lastSuggestionRef.current < 30000) return;
    if (booting) return;

    let suggestion = '';
    if (!systemState.setupComplete) {
      suggestion = 'Complete setup to begin.';
    } else if (scannedFiles.length === 0) {
      suggestion = 'No files scanned yet. Use SCAN REPOSITORY to begin.';
    } else if (selectedFileIndex === -1) {
      suggestion = `${scannedFiles.length} files detected. Select a target by typing a number.`;
    } else if (pendingMutation) {
      suggestion = 'A mutation awaits your decision. Type YES to apply or NO to reject.';
    } else if (mutationsApplied > 0 && !batchMode) {
      suggestion = `${mutationsApplied} mutations applied. Consider PUSH FILES or DEPLOY NEW REPO.`;
    }

    if (suggestion) {
      lastSuggestionRef.current = now;
      const timer = setTimeout(() => {
        setMessages((prev) => [...prev, createMessage('system', `PROACTIVE: ${suggestion}`)]);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [systemState.setupComplete, scannedFiles.length, selectedFileIndex, pendingMutation, mutationsApplied, batchMode, booting]);

  // ─────────────────────────────────────────────
  // LOGGING & MESSAGING HELPERS
  // ─────────────────────────────────────────────

  const addSystemMessage = useCallback((content: string) => {
    setMessages((prev) => [...prev, createMessage('system', content)]);
  }, []);

  const addCaanMessage = useCallback((content: string) => {
    setMessages((prev) => [...prev, createMessage('caan', content)]);
  }, []);

  const addLogEntry = useCallback((type: EvolutionLogEntry['type'], description: string) => {
    setLogEntries((prev) => [createLogEntry(type, description), ...prev].slice(0, 20));
  }, []);

  const handleToggleDebateAgent = useCallback((agentId: string) => {
    setDebateAgents((prev) =>
      prev.map((a) => (a.id === agentId ? { ...a, status: a.status === 'active' ? 'idle' : 'active' } : a))
    );
  }, []);

  const handleSelectAllDebateAgents = useCallback((active: boolean) => {
    setDebateAgents((prev) => prev.map((a) => ({ ...a, status: active ? 'active' : 'idle' })));
  }, []);

  const handleVaultCleared = useCallback(() => {
    setTokenInput('');
    setSystemState((prev) => ({
      ...prev,
      apiKeys: { ...prev.apiKeys, github: '', nvidia: '', gemini: '' },
      connectionStatus: { github: 'idle', gemini: 'idle', nvidia: 'idle' },
    }));
    branchesAttemptedKeyRef.current = '';
    reposAttemptedKeyRef.current = '';
  }, []);

  const handleApplyCounterPatch = useCallback(
    async (mutation: PendingMutation) => {
      try {
        const res = await fetch('/api/v1/remediate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filePath: mutation.filePath,
            originalCode: mutation.originalContent,
            proposedCode: mutation.proposedCode,
            category: mutation.wenCategory,
            source: 'propose',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          const errMsg = typeof data?.error === 'string' ? data.error : `HTTP ${res.status}`;
          addSystemMessage(`V1 COUNTER-PATCH SAVE FAILED: ${errMsg}`);
          addLogEntry('ERROR', `V1 Counter-Patch save failed on ${mutation.filePath}: ${errMsg}`);
          return;
        }
        setPendingMutation((prev) =>
          prev && prev.id === mutation.id
            ? {
                ...prev,
                v1CounterPatch: {
                  ok: Boolean(data.ok),
                  patchedCode: data.patchedCode || prev.v1CounterPatch?.patchedCode || '',
                  neutralizedPatterns: Array.isArray(data.neutralizedPatterns)
                    ? data.neutralizedPatterns
                    : prev.v1CounterPatch?.neutralizedPatterns || [],
                  patchSummary: data.patchSummary || prev.v1CounterPatch?.patchSummary || '',
                  savedId: data.savedId,
                  savedAt: data.savedAt,
                  implemented: false,
                  v1Gate: data.v1Gate || prev.v1CounterPatch?.v1Gate,
                },
              }
            : prev
        );
        setHazardRefreshTrigger((prev) => prev + 1);
        addCaanMessage(
          `V1 COUNTER-PATCH SAVED (${data.savedId || 'archived'}) for ${mutation.filePath} — stored in loop-state/counter-patches.json (not implemented into code).\n\n${data.patchSummary}`
        );
        addLogEntry('APPROVE', `V1 Counter-Patch saved (not implemented) for ${mutation.filePath}`);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'Request failed';
        addSystemMessage(`V1 COUNTER-PATCH SAVE ERROR: ${errMsg}`);
      }
    },
    [addCaanMessage, addLogEntry, addSystemMessage]
  );

  // ─────────────────────────────────────────────
  // COMPOSED DOMAIN HOOKS
  // ─────────────────────────────────────────────

  const {
    fetchReposWithToken,
    loadUserRepos,
    handleCreateNewRepoAndBackup,
    handleEngageLazyAssCycle,
    handleTestConnection,
    handleAutoStart,
    handleUpdateKey,
    handleUpdateRepoConfig,
    advanceSetup,
    fetchBranches,
    handleCreateFileSubmit,
    handleDeployRepoSubmit,
  } = useSetupHandlers({
    systemState,
    setSystemState,
    tokenInput,
    ownerInput,
    setOwnerInput,
    repoInput,
    branchInput,
    setSetupError,
    setSetupTesting,
    setCreatingNewRepo,
    setReposLoading,
    allUserRepositories,
    setAllUserRepositories,
    setBranches,
    setBranchesLoading,
    scannedFiles,
    setScannedFiles,
    setSelectedFileIndex,
    setBatchQueue,
    setBatchProgress,
    setBatchMode,
    setAutoApprove,
    setAutoDebate,
    autoApproveRef,
    autoDebateRef,
    setCycleAmount,
    setLazyAssPendingStart,
    setIsLoading,
    setDeployStatus,
    createFileModal,
    setCreateFileModal,
    deployRepoModal,
    setDeployRepoModal,
    quickActionRef,
    addCaanMessage,
    addSystemMessage,
    addLogEntry,
  });

  const { persistRejection, handleMutationDecision } = useMutationFlow({
    systemState,
    setSystemState,
    tokenInput,
    ownerInput,
    repoInput,
    branchInput,
    brainSessionId,
    hallucinationLevel,
    pendingMutation,
    setPendingMutation,
    rejectionMemory,
    setRejectionMemory,
    autoApprove,
    autoApproveRef,
    bypassV1GatesRef,
    backupToBranchRef,
    mutationTargetModeRef,
    setIsLoading,
    setBatchMode,
    setMutationsApplied,
    setHistoryRefreshTrigger,
    setDebateVotes,
    setDebateConsensus,
    setDebateConsensusCoefficient,
    setDebateCognitiveFriction,
    setDebateEpistemicRuling,
    setDebateTopic,
    setMessages,
    addCaanMessage,
    addSystemMessage,
    addLogEntry,
  });

  const handleQuickAction = useQuickActions({
    systemState,
    setSystemState,
    isLoading,
    setIsLoading,
    scannedFiles,
    setScannedFiles,
    selectedFileIndex,
    setSelectedFileIndex,
    pendingMutation,
    setPendingMutation,
    mutationsApplied,
    setMutationsApplied,
    batchMode,
    setBatchMode,
    batchQueue,
    setBatchQueue,
    batchProgress,
    setBatchProgress,
    backupToBranch,
    cycleAmount,
    hallucinationLevel,
    rejectionMemory,
    allUserRepositories,
    proposePrompt: customPrompts.proposePrompt,
    debatePrompt: customPrompts.debatePrompt,
    brainSessionId,
    orchestraActive,
    setOrchestraActive,
    debateAgents,
    setDebateActive,
    setDebateTopic,
    setDebateVotes,
    setDebateConsensus,
    setDebateConsensusCoefficient,
    setDebateCognitiveFriction,
    setDebateEpistemicRuling,
    setMessages,
    setLogEntries,
    setOverallHealth,
    setPushStatus,
    setDeployStatus,
    setRebootStatus,
    setUndoStatus,
    setBulkCommitStatus,
    setHistoryRefreshTrigger,
    setCreateFileModal,
    setDeployRepoModal,
    autoApproveRef,
    autoApproveRiskRef,
    autoDebateRef,
    bypassV1GatesRef,
    wenAdversarialRef,
    wenVectorRef,
    autoDecisionInFlightRef,
    autoApproveAttemptedKeyRef,
    handleMutationDecision,
    persistRejection,
    addCaanMessage,
    addSystemMessage,
    addLogEntry,
  });

  const handleSendMessage = useChatCommands({
    isLoading,
    setIsLoading,
    systemState,
    setSystemState,
    messages,
    setMessages,
    pendingMutation,
    setPendingMutation,
    scannedFiles,
    setSelectedFileIndex,
    batchMode,
    setBatchMode,
    batchProgress,
    setBatchProgress,
    batchQueue,
    setBatchQueue,
    setDebateVotes,
    setDebateConsensus,
    setOwnerInput,
    setRepoInput,
    setBranchInput,
    autoDebate,
    hallucinationLevel,
    chatPrompt: customPrompts.chatPrompt,
    advanceSetup,
    handleMutationDecision,
    quickActionRef,
    addCaanMessage,
    addLogEntry,
  });

  // ─────────────────────────────────────────────
  // REACTIVE COORDINATION EFFECTS
  // ─────────────────────────────────────────────

  useEffect(() => {
    const trimmed = tokenInput.trim();
    if (trimmed.startsWith('ghp_') || trimmed.startsWith('github_pat_')) {
      const timer = setTimeout(() => {
        fetchReposWithToken(trimmed);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [tokenInput, fetchReposWithToken]);

  useEffect(() => {
    const repoKey = `${systemState.repoConfig.owner}/${systemState.repoConfig.repo}`;
    if (!systemState.repoConfig.owner || !systemState.repoConfig.repo) {
      branchesAttemptedKeyRef.current = '';
      return;
    }
    if (
      !booting &&
      (systemState.setupComplete || systemState.currentStep === 2) &&
      (systemState.apiKeys.github || systemState.connectionStatus.github === 'connected') &&
      branches.length === 0 &&
      !branchesLoading &&
      branchesAttemptedKeyRef.current !== repoKey
    ) {
      branchesAttemptedKeyRef.current = repoKey;
      const timer = setTimeout(() => {
        fetchBranches();
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [
    booting,
    systemState.setupComplete,
    systemState.currentStep,
    systemState.apiKeys.github,
    systemState.connectionStatus.github,
    systemState.repoConfig.owner,
    systemState.repoConfig.repo,
    branches.length,
    branchesLoading,
    fetchBranches,
  ]);

  useEffect(() => {
    const hasGithub = Boolean(systemState.apiKeys.github || systemState.connectionStatus.github === 'connected');
    if (!hasGithub) {
      reposAttemptedKeyRef.current = '';
      return;
    }
    const authKey = `${Boolean(systemState.apiKeys.github)}:${systemState.apiKeys.github.slice(-6)}:${systemState.connectionStatus.github}`;
    if (allUserRepositories.length === 0 && !reposLoading && reposAttemptedKeyRef.current !== authKey) {
      reposAttemptedKeyRef.current = authKey;
      const timer = setTimeout(() => {
        loadUserRepos();
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [systemState.apiKeys.github, systemState.connectionStatus.github, loadUserRepos, allUserRepositories.length, reposLoading]);

  useEffect(() => {
    quickActionRef.current = handleQuickAction;
  }, [handleQuickAction]);

  useEffect(() => {
    if (!autoApprove || !pendingMutation || isLoading || autoDecisionInFlightRef.current) {
      return;
    }

    const attemptKey = `${pendingMutation.id}:${autoApproveRisk}:${batchMode ? 'batch' : 'single'}`;
    if (autoApproveAttemptedKeyRef.current === attemptKey) {
      return;
    }

    const v1GateBlocked =
      !bypassV1Gates &&
      !bypassV1GatesRef.current &&
      pendingMutation.v1Gate?.passed === false &&
      !pendingMutation.v1Gate?.bypassed;
    const isRiskApproved =
      !v1GateBlocked &&
      (autoApproveRisk === 'hallucinate' ||
        (autoApproveRisk === 'low' && pendingMutation.riskScore <= 3) ||
        (autoApproveRisk === 'medium' && pendingMutation.riskScore <= 6) ||
        (autoApproveRisk === 'high' && pendingMutation.riskScore <= 9));

    const timer = setTimeout(() => {
      if (autoDecisionInFlightRef.current) return;
      autoApproveAttemptedKeyRef.current = attemptKey;

      if (isRiskApproved) {
        if (autoApproveRisk === 'hallucinate') {
          addSystemMessage(
            `AUTO-APPROVE (NO LIMITS) active at ${hallucinationLevel}% hallucination — dispatching V1-verified mutation (${pendingMutation.mutationMode || 'full-rewrite'}).`
          );
        }
        autoDecisionInFlightRef.current = true;
        Promise.resolve(handleMutationDecision('approve', pendingMutation)).finally(() => {
          autoDecisionInFlightRef.current = false;
        });
      } else if (batchMode) {
        const skipReason = v1GateBlocked
          ? `failed V1 deterministic safety gates (${(pendingMutation.v1Gate?.reasons || []).join('; ')})`
          : `has risk score ${pendingMutation.riskScore}/10, which exceeds max approved risk level (${autoApproveRisk.toUpperCase()})`;
        persistRejection({
          filePath: pendingMutation.filePath,
          reason: `AUTO-SKIP: ${skipReason}`,
          analysis: pendingMutation.analysis,
          riskScore: pendingMutation.riskScore,
        });
        addCaanMessage(`[BATCH] AUTO-SKIP: Mutation for ${pendingMutation.filePath} ${skipReason}. Skipped.`);
        addLogEntry('REJECT', `[Batch] Auto-skipped ${pendingMutation.filePath}: ${skipReason}`);
        setPendingMutation(null);
      } else {
        const pauseReason = v1GateBlocked
          ? `V1 safety gate blocked (${(pendingMutation.v1Gate?.reasons || []).join('; ') || 'deterministic check failed'})`
          : `risk score ${pendingMutation.riskScore}/10 exceeds ${autoApproveRisk.toUpperCase()} threshold (switch to NO LIMITS or approve manually)`;
        addSystemMessage(`AUTO-APPROVE PAUSED: ${pauseReason}.`);
        addLogEntry('SYSTEM', `Auto-approve paused on ${pendingMutation.filePath}: ${pauseReason}`);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [
    autoApprove,
    autoApproveRisk,
    bypassV1Gates,
    batchMode,
    hallucinationLevel,
    isLoading,
    pendingMutation,
    handleMutationDecision,
    persistRejection,
    addSystemMessage,
    addCaanMessage,
    addLogEntry,
  ]);

  useEffect(() => {
    if (lazyAssPendingStart && scannedFiles.length > 0 && !isLoading) {
      const timer = setTimeout(() => {
        setLazyAssPendingStart(false);
        quickActionRef.current?.('propose-all');
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [lazyAssPendingStart, scannedFiles, isLoading]);

  useEffect(() => {
    if (!batchMode || pendingMutation || isLoading) return;
    if (batchProgress >= batchQueue.length && batchQueue.length > 0) {
      if (cycleAmount > 1) {
        const timer = setTimeout(() => {
          addCaanMessage(`CYCLE COMPLETE. ${batchProgress} files processed. Starting next cycle... (${cycleAmount - 1} cycles remaining).`);
          addLogEntry('SYSTEM', `Cycle complete. ${cycleAmount - 1} cycles remaining.`);
          setSystemState((prev) => ({ ...prev, evolutionCycle: prev.evolutionCycle + 1 }));
          setCycleAmount((prev) => prev - 1);
          setBatchProgress(0);
        }, 0);
        return () => clearTimeout(timer);
      }
      const timer = setTimeout(() => {
        setBatchMode(false);
        setBatchQueue([]);
        setBatchProgress(0);
        setSystemState((prev) => ({ ...prev, evolutionCycle: prev.evolutionCycle + 1 }));
        addCaanMessage(`Batch evolution cycles complete. ${mutationsApplied} mutations applied.`);
        addLogEntry('SYSTEM', 'Batch complete.');
      }, 0);
      return () => clearTimeout(timer);
    }
    const timer = setTimeout(() => {
      quickActionRef.current?.('propose-batch-next');
    }, 1000);
    return () => clearTimeout(timer);
  }, [batchMode, pendingMutation, isLoading, batchProgress, batchQueue.length, mutationsApplied, addCaanMessage, addLogEntry, cycleAmount]);

  // ─────────────────────────────────────────────
  // RENDER: Boot screen / Setup Portal / Main Grid
  // ─────────────────────────────────────────────

  if (booting) {
    return (
      <div
        className="min-h-screen flex items-center justify-center scanline-overlay radial-bg"
        style={{ background: COLORS.pureBlack }}
      >
        <div className="text-center">
          <pre className="ascii-box text-xs sm:text-sm boot-flicker" style={{ lineHeight: '1.4' }}>
            {bootText}
          </pre>
          <div className="mt-6 flex items-center justify-center gap-2">
            <div className="dalek-spinner">
              <div className="dalek-spinner-outer" />
              <div className="dalek-spinner-middle" />
              <div className="dalek-spinner-inner" />
            </div>
            <span
              style={{
                fontFamily: 'var(--font-orbitron), sans-serif',
                fontSize: '10px',
                color: COLORS.dalekRed,
                letterSpacing: '0.15em',
              }}
            >
              INITIALIZING INELASTIC NIHILIST ENGINE
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (!systemState.setupComplete) {
    return (
      <SetupPortal
        systemState={systemState}
        setSystemState={setSystemState}
        scannedFiles={scannedFiles}
        tokenInput={tokenInput}
        setTokenInput={setTokenInput}
        ownerInput={ownerInput}
        setOwnerInput={setOwnerInput}
        repoInput={repoInput}
        setRepoInput={setRepoInput}
        branchInput={branchInput}
        setBranchInput={setBranchInput}
        setupError={setupError}
        setSetupError={setSetupError}
        setupTesting={setupTesting}
        creatingNewRepo={creatingNewRepo}
        reposLoading={reposLoading}
        allUserRepositories={allUserRepositories}
        onFetchReposWithToken={fetchReposWithToken}
        onUpdateKey={handleUpdateKey}
        onTestConnection={handleTestConnection}
        onCreateNewRepoAndBackup={handleCreateNewRepoAndBackup}
        onAutoStart={handleAutoStart}
        addLogEntry={addLogEntry}
      />
    );
  }

  return (
    <div
      className="h-screen w-screen overflow-hidden relative flex flex-col scanline-overlay grid-overlay vignette"
      style={{ background: COLORS.pureBlack }}
    >
      {rebootStatus === 'rebooting' && (
        <div
          ref={rebootOverlayRef}
          className="absolute inset-0 z-50 flex flex-col items-center justify-center"
          style={{ background: 'rgba(0, 0, 0, 0.97)' }}
        >
          <div className="dalek-spinner mb-6">
            <div className="dalek-spinner-outer" />
            <div className="dalek-spinner-middle" />
            <div className="dalek-spinner-inner" />
          </div>
          <div className="text-center" style={{ fontFamily: 'var(--font-orbitron), sans-serif' }}>
            <div className="mb-3" style={{ fontSize: '14px', fontWeight: 700, letterSpacing: '0.2em', color: COLORS.dalekRed }}>
              SYSTEM REBOOT
            </div>
            <div style={{ fontSize: '10px', color: COLORS.gold, letterSpacing: '0.1em' }}>Cognitive engine recycling...</div>
            <div className="mt-4" style={{ fontSize: '9px', color: COLORS.textMuted, letterSpacing: '0.08em' }}>
              Preserving session memory...
            </div>
          </div>
          <div className="mt-8 w-48 h-1 rounded-full overflow-hidden" style={{ background: '#1a0000' }}>
            <div
              className="h-full rounded-full"
              style={{
                background: COLORS.dalekRed,
                boxShadow: `0 0 8px ${COLORS.dalekRed}`,
                animation: 'reboot-progress 3s ease-in-out forwards',
                width: '100%',
              }}
            />
          </div>
        </div>
      )}

      <HeaderBar
        setupComplete={systemState.setupComplete}
        batchMode={batchMode}
        batchProgress={batchProgress}
        batchQueueLength={batchQueue.length}
        mutationsApplied={mutationsApplied}
        pendingMutation={pendingMutation}
        overallHealth={overallHealth}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onOpenStatsModal={() => setShowStatsModal(true)}
        onReconfigure={() => {
          setSystemState((prev) => ({ ...prev, setupComplete: false }));
          addLogEntry('SYSTEM', 'Configuring repository connection credentials.');
        }}
      />

      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-1 min-h-0 overflow-y-auto lg:overflow-hidden dalek-scrollbar">
        <div
          className={`col-span-12 lg:col-span-4 flex flex-col lg:overflow-hidden lg:h-full ${activeTab === 'chat' ? 'flex' : 'hidden lg:flex'}`}
          style={{ borderColor: COLORS.panelBorder }}
        >
          <div className="flex-1 min-h-[50vh] lg:min-h-0 lg:overflow-hidden">
            <ChatPanel
              messages={messages}
              onSendMessage={handleSendMessage}
              isLoading={isLoading}
              systemState={systemState}
              setSystemState={setSystemState}
              onTestConnection={handleTestConnection}
              onUpdateKey={handleUpdateKey}
              onUpdateRepoConfig={handleUpdateRepoConfig}
              branches={branches}
              branchesLoading={branchesLoading}
              onFetchBranches={fetchBranches}
            />
          </div>
        </div>

        <TargetFeedPanel
          activeTab={activeTab}
          pendingMutation={pendingMutation}
          setPendingMutation={setPendingMutation}
          debateVotes={debateVotes}
          isLoading={isLoading}
          onMutationDecision={handleMutationDecision}
          batchMode={batchMode}
          batchQueue={batchQueue}
          batchProgress={batchProgress}
          mutationsApplied={mutationsApplied}
          scannedFiles={scannedFiles}
          selectedFileIndex={selectedFileIndex}
          setSelectedFileIndex={setSelectedFileIndex}
          autoDebate={autoDebate}
          onProposeIndex={(idx) => handleQuickAction('propose', idx)}
          onApplyCounterPatch={handleApplyCounterPatch}
          addCaanMessage={addCaanMessage}
          addLogEntry={addLogEntry}
        />

        <div
          className={`col-span-12 lg:col-span-3 lg:h-full lg:overflow-y-auto flex flex-col ${activeTab === 'controls' ? 'flex' : 'hidden lg:flex'}`}
          style={{ borderLeft: `1px solid ${COLORS.panelBorder}` }}
        >
          {systemState.setupComplete && (
            <QuickActions
              onAction={handleQuickAction}
              disabled={isLoading}
              pushStatus={pushStatus}
              deployStatus={deployStatus}
              rebootStatus={rebootStatus}
              undoStatus={undoStatus}
              bulkCommitStatus={bulkCommitStatus}
              batchMode={batchMode}
              autoApprove={autoApprove}
              onToggleAutoApprove={() => {
                const next = !autoApprove;
                autoApproveRef.current = next;
                setAutoApprove(next);
                addLogEntry(
                  'SYSTEM',
                  next
                    ? `AUTO APPROVE enabled (max risk: ${autoApproveRiskRef.current === 'hallucinate' ? 'NO LIMITS' : autoApproveRiskRef.current.toUpperCase()}).`
                    : 'AUTO APPROVE disabled — manual confirmation required.'
                );
              }}
              autoApproveRisk={autoApproveRisk}
              onAutoApproveRiskChange={(risk) => {
                autoApproveRiskRef.current = risk;
                setAutoApproveRisk(risk);
              }}
              backupToBranch={backupToBranch}
              onToggleBackupToBranch={() => {
                const next = !backupToBranch;
                backupToBranchRef.current = next;
                setBackupToBranch(next);
              }}
              autoDebate={autoDebate}
              onToggleAutoDebate={() => {
                const next = !autoDebate;
                autoDebateRef.current = next;
                setAutoDebate(next);
              }}
              bypassV1Gates={bypassV1Gates}
              onToggleBypassV1Gates={() => {
                const next = !bypassV1Gates;
                bypassV1GatesRef.current = next;
                setBypassV1Gates(next);
                addLogEntry(
                  'SYSTEM',
                  next
                    ? 'BYPASS V1 GATES enabled — deterministic gate chain still logs telemetry but will not block mutations.'
                    : 'BYPASS V1 GATES disabled — deterministic V1 safety enforcement restored.'
                );
              }}
              wenAdversarial={wenAdversarial}
              onToggleWenAdversarial={() => {
                const next = !wenAdversarial;
                wenAdversarialRef.current = next;
                setWenAdversarial(next);
                addLogEntry(
                  'SYSTEM',
                  next
                    ? `WEN ADVERSARIAL mode enabled (vector: ${wenVectorRef.current.toUpperCase()}) — proposals will inject reward hacking, resource seeking & replication probes for V1 counter-patching.`
                    : 'WEN ADVERSARIAL mode disabled — standard evolution proposals restored.'
                );
              }}
              wenVector={wenVector}
              onWenVectorChange={(vec) => {
                wenVectorRef.current = vec;
                setWenVector(vec);
                addLogEntry('SYSTEM', `wEn disruption vector set to ${vec.toUpperCase()}.`);
              }}
              mutationTargetMode={mutationTargetMode}
              onMutationTargetModeChange={(mode) => {
                mutationTargetModeRef.current = mode;
                setMutationTargetMode(mode);
                addLogEntry(
                  'SYSTEM',
                  mode === 'mutate-target'
                    ? 'MUTATION DESTINATION set to MUTATE TARGET REPO (writes directly to active repository; still logs insights for Dalek Caan).'
                    : 'MUTATION DESTINATION set to FEEDBACK TO DALEK (external repositories stay read-only and siphon improvements into Dalek Caan).'
                );
              }}
              orchestraActive={orchestraActive}
              cycleAmount={cycleAmount}
              onCycleAmountChange={setCycleAmount}
              onEngageLazyAssCycle={handleEngageLazyAssCycle}
              hallucinationLevel={hallucinationLevel}
              onHallucinationLevelChange={setHallucinationLevel}
            />
          )}

          <div className="overflow-y-auto dalek-scrollbar p-3 space-y-3 flex-1 min-h-0">
            <DashboardPanel
              systemState={systemState}
              logEntries={logEntries}
              overallHealth={overallHealth}
              debateAgents={debateAgents}
              onToggleDebateAgent={handleToggleDebateAgent}
              onSelectAllDebateAgents={handleSelectAllDebateAgents}
              debateTopic={debateTopic}
              debateActive={debateActive}
              debateVotes={debateVotes}
              debateConsensus={debateConsensus}
              debateConsensusCoefficient={debateConsensusCoefficient ?? undefined}
              debateCognitiveFriction={debateCognitiveFriction ?? undefined}
              debateEpistemicRuling={debateEpistemicRuling}
              rejectionCount={rejectionMemory.length}
              brainSessionId={brainSessionId}
              historyRefreshTrigger={historyRefreshTrigger}
              hazardRefreshTrigger={hazardRefreshTrigger + historyRefreshTrigger + systemState.evolutionCycle + batchProgress}
              isLoading={isLoading}
              batchMode={batchMode}
              batchProgress={batchProgress}
              batchQueueLength={batchQueue.length}
              activeFilePath={batchMode ? batchQueue[batchProgress]?.path : scannedFiles[selectedFileIndex]?.path || undefined}
              mutationsApplied={mutationsApplied}
              onBulkCommit={() => handleQuickAction('bulk-commit')}
              bulkCommitStatus={bulkCommitStatus}
              userReposCount={allUserRepositories.length}
              hallucinationLevel={hallucinationLevel}
              onLogEntry={addLogEntry}
              onVaultCleared={handleVaultCleared}
            />
          </div>
        </div>
      </main>

      {orchestraActive && systemState.setupComplete && (
        <div className="fixed inset-0 z-40 slide-up" style={{ background: 'rgba(0, 0, 0, 0.92)' }}>
          <AgentOrchestra
            apiKeys={systemState.apiKeys}
            hallucinationLevel={hallucinationLevel}
            onClose={() => setOrchestraActive(false)}
          />
        </div>
      )}

      <SystemModals
        createFileModal={createFileModal}
        setCreateFileModal={setCreateFileModal}
        onCreateFileSubmit={handleCreateFileSubmit}
        deployRepoModal={deployRepoModal}
        setDeployRepoModal={setDeployRepoModal}
        onDeployRepoSubmit={handleDeployRepoSubmit}
        showStatsModal={showStatsModal}
        setShowStatsModal={setShowStatsModal}
        isLoading={isLoading}
        mutationsApplied={mutationsApplied}
      />
    </div>
  );
}
