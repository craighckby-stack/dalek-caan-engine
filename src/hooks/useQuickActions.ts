'use client';

import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { INTRO_MESSAGES } from '@/lib/constants';
import { BINARY_EXTENSIONS, createId, createLogEntry, createMessage } from '@/lib/page-utils';
import type { UserRepoSummary } from '@/components/SetupPortal';
import type {
  AgentVote,
  DebateAgent,
  EvolutionLogEntry,
  GitHubFile,
  Message,
  PendingMutation,
  RejectionMemory,
  SystemState,
  WenDisruptionCategory,
} from '@/lib/types';

interface UseQuickActionsParams { // Enforces clean, composite state input mirroring high-level architecture (e.g., Aether_Forge-) system integration schema. 
  systemState: SystemState;
  setSystemState: Dispatch<SetStateAction<SystemState>>;
  isLoading: boolean;
  setIsLoading: (val: boolean) => void;
  scannedFiles: GitHubFile[];
  setScannedFiles: Dispatch<SetStateAction<GitHubFile[]>>;
  selectedFileIndex: number;
  setSelectedFileIndex: (idx: number) => void;
  pendingMutation: PendingMutation | null;
  setPendingMutation: Dispatch<SetStateAction<PendingMutation | null>>;
  mutationsApplied: number;
  setMutationsApplied: Dispatch<SetStateAction<number>>;
  batchMode: boolean;
  setBatchMode: (val: boolean) => void;
  batchQueue: GitHubFile[];
  setBatchQueue: Dispatch<SetStateAction<GitHubFile[]>>;
  batchProgress: number;
  setBatchProgress: Dispatch<SetStateAction<number>>;
  backupToBranch: boolean;
  cycleAmount: number;
  hallucinationLevel: number;
  rejectionMemory: RejectionMemory[];
  allUserRepositories: UserRepoSummary[];
  proposePrompt: string;
  debatePrompt: string;
  brainSessionId: string;
  orchestraActive: boolean;
  setOrchestraActive: Dispatch<SetStateAction<boolean>>;
  debateAgents: DebateAgent[];
  setDebateActive: Dispatch<SetStateAction<boolean>>;
  setDebateTopic: (val: string) => void;
  setDebateVotes: Dispatch<SetStateAction<AgentVote[]>>;
  setDebateConsensus: (val: string) => void;
  setDebateConsensusCoefficient: (val: number | null) => void;
  setDebateCognitiveFriction: (val: number | null) => void;
  setDebateEpistemicRuling: (val: string) => void;
  setMessages: Dispatch<SetStateAction<Message[]>>; // Ensure array initialization or merge strategy is handled by hook implementation, not just the signature.
  setLogEntries: Dispatch<SetStateAction<EvolutionLogEntry[]>>; // Ensure array initialization or merge strategy is handled by hook implementation, not just the signature.
  setOverallHealth: (val: 'healthy' | 'warning' | 'critical') => void;
  setPushStatus: Dispatch<SetStateAction<'idle' | 'pushing' | 'success' | 'error'>>;
  setDeployStatus: Dispatch<SetStateAction<'idle' | 'deploying' | 'success' | 'error'>>;
  setRebootStatus: Dispatch<SetStateAction<'idle' | 'rebooting' | 'success' | 'error'>>;
  setUndoStatus: Dispatch<SetStateAction<'idle' | 'undoing' | 'success' | 'error'>>;
  setBulkCommitStatus: Dispatch<SetStateAction<'idle' | 'committing' | 'success' | 'error'>>;
  setHistoryRefreshTrigger: Dispatch<SetStateAction<number>>;
  setCreateFileModal: Dispatch<SetStateAction<{ isOpen: boolean; path: string; content: string }>>;
  setDeployRepoModal: Dispatch<SetStateAction<{ isOpen: boolean; repoName: string }>>;
  autoApproveRef: MutableRefObject<boolean>;
  autoApproveRiskRef: MutableRefObject<'low' | 'medium' | 'high' | 'hallucinate'>;
  autoDebateRef: MutableRefObject<boolean>;
  bypassV1GatesRef: MutableRefObject<boolean>;
  wenAdversarialRef: MutableRefObject<boolean>;
  wenVectorRef: MutableRefObject<'auto' | WenDisruptionCategory>;
  autoDecisionInFlightRef: MutableRefObject<boolean>;
  autoApproveAttemptedKeyRef: MutableRefObject<string | null>;
  handleMutationDecision: (decision: 'approve' | 'approve-stage' | 'reject', overrideMutation?: PendingMutation) => Promise<void>;
  persistRejection: (entry: { filePath: string; reason: string; analysis: string; riskScore: number }) => void;
  addCaanMessage: (content: string) => void;
  addSystemMessage: (content: string) => void;
  addLogEntry: (type: EvolutionLogEntry['type'], description: string) => void;
}

function isTransientFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError') return true;
  return /failed to fetch|networkerror|load failed|network request failed|fetch failed|econnreset|socket/i.test(err.message);
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 502, 503, 504]);

async function waitForServerHealth(maxWaitMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3000);
      const res = await fetch('/api', { method: 'GET', cache: 'no-store', signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) return true;
    } catch {
      // Server still restarting or temporarily unreachable
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
}

async function fetchWithRetry(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  options: { timeoutMs: number; maxAttempts?: number; baseDelayMs?: number }
): Promise<{ response: Response | null; networkFailure: boolean; lastError: string }> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 1500;
  let lastError = 'Network request failed';
  let lastWasNetwork = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timer);
      if (TRANSIENT_HTTP_STATUSES.has(response.status) && attempt < maxAttempts) {
        lastError = `HTTP ${response.status}`;
        lastWasNetwork = false;
        await new Promise((r) => setTimeout(r, baseDelayMs * attempt));
        continue;
      }
      return {
        response,
        networkFailure: TRANSIENT_HTTP_STATUSES.has(response.status),
        lastError: response.ok ? '' : `HTTP ${response.status}`,
      };
    } catch (err) {
      clearTimeout(timer);
      lastWasNetwork = isTransientFetchError(err);
      lastError =
        err instanceof Error && err.name === 'AbortError'
          ? `Request timed out (${Math.round(options.timeoutMs / 1000)}s)`
          : err instanceof Error
            ? err.message
            : 'Network error';
      if (attempt < maxAttempts && lastWasNetwork) {
        await waitForServerHealth(12_000);
        await new Promise((r) => setTimeout(r, baseDelayMs * attempt));
        continue;
      }
      return { response: null, networkFailure: lastWasNetwork, lastError };
    }
  }

  return { response: null, networkFailure: lastWasNetwork, lastError };
}

function compactReposContext(repos: UserRepoSummary[]) {
  return repos.slice(0, 40).map((r) => {
    const desc = (r as UserRepoSummary & { description?: string | null }).description;
    return {
      fullName: r.fullName,
      name: r.name,
      description: typeof desc === 'string' ? desc.slice(0, 180) : '',
      language: r.language || '',
      isGlobalSiphon: Boolean(r.isGlobalSiphon),
    };
  });
}

export function useQuickActions(params: UseQuickActionsParams) {
  const {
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
    proposePrompt,
    debatePrompt,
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
  } = params;

  return useCallback(
    async (action: string, overrideFileIndex?: number) => {
      if (!systemState.setupComplete || isLoading) return;

      const { apiKeys, repoConfig, connectionStatus } = systemState;
      const hasGithubAuth = Boolean(apiKeys.github || connectionStatus.github === 'connected');

      switch (action) {
        case 'scan': {
          if (!hasGithubAuth || !repoConfig.owner || !repoConfig.repo) {
            addCaanMessage('GitHub token and repo required.');
            return;
          }
          setIsLoading(true);
          addCaanMessage(`Scanning ${repoConfig.owner}/${repoConfig.repo} on branch ${repoConfig.branch}...`);

          try {
            const res = await fetch('/api/github/scan', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                token: apiKeys.github,
                owner: repoConfig.owner,
                repo: repoConfig.repo,
                branch: repoConfig.branch,
              }),
            });
            const data = await res.json();

            if (data.files) {
              setScannedFiles(data.files);
              setSelectedFileIndex(-1);
              const truncatedNote = data.truncated ? '\n\n[WARNING] Repository tree exceeded GitHub API entry limit and is truncated.' : '';
              const excludedNote =
                typeof data.excludedCount === 'number' && data.excludedCount > 0
                  ? `\nFiltered out ${data.excludedCount} non-source entries (logs/artifacts: ${data.excludedBreakdown?.artifactsAndLogs ?? 0}, build/deps: ${data.excludedBreakdown?.dependenciesAndBuild ?? 0}, legal/locks: ${data.excludedBreakdown?.legalAndMeta ?? 0}).`
                  : '';
              const summary = `Repository scanned. ${data.total} executable/config files found.${excludedNote}\n\n${data.files.slice(0, 15).map((f: GitHubFile, i: number) => `  ${i + 1}. ${f.path} (${(f.size / 1024).toFixed(1)}KB)`).join('\n')}${data.total > 15 ? `\n  ... and ${data.total - 15} more` : ''}${truncatedNote}\n\nType a number to select a file, then PROPOSE MUTATION.`;
              setMessages((prev) => [...prev, createMessage('caan', summary)]);
              setSystemState((prev) => ({ ...prev, evolutionCycle: prev.evolutionCycle + 1 }));
              addLogEntry('SCAN', `Scanned ${repoConfig.owner}/${repoConfig.repo} — ${data.total} files${data.excludedCount ? ` (${data.excludedCount} excluded)` : ''}${data.truncated ? ' (TRUNCATED)' : ''}.`);
            } else {
              addCaanMessage(`Scan failed: ${data.error || 'Unknown error'}`);
              addLogEntry('ERROR', 'Repository scan failed.');
            }
          } catch {
            addCaanMessage('Network error during scan.');
            addLogEntry('ERROR', 'Scan network error.');
          } finally {
            setIsLoading(false);
          }
          break;
        }

        case 'analyze': {
          if (scannedFiles.length === 0) {
            addCaanMessage('Scan a repository first.');
            return;
          }
          if (selectedFileIndex >= 0 && selectedFileIndex < scannedFiles.length) {
            const file = scannedFiles[selectedFileIndex];
            addCaanMessage(`Selected file: ${file.path} (${(file.size / 1024).toFixed(1)}KB).\n\nUse PROPOSE MUTATION to evolve this file.`);
          } else {
            const fileList = scannedFiles.slice(0, 30).map((f, i) => `${i + 1}. ${f.path}`).join('\n');
            addCaanMessage(`Available files:\n${fileList}\n\nTell me which file to target. Type a number (1-${scannedFiles.length}) or a file path.`);
          }
          break;
        }

        case 'propose': {
          if (scannedFiles.length === 0) {
            addCaanMessage('I need to scan the repository first. Run SCAN REPOSITORY, then select a file.');
            return;
          }
          const targetIndex = overrideFileIndex !== undefined ? overrideFileIndex : selectedFileIndex;
          if (pendingMutation && overrideFileIndex === undefined) {
            addCaanMessage('A mutation is pending. Type YES to apply or NO to reject.');
            return;
          }
          if (pendingMutation && overrideFileIndex !== undefined) {
            setPendingMutation(null);
          }
          let sourceFile: GitHubFile | undefined;
          if (targetIndex >= 0 && targetIndex < scannedFiles.length) {
            sourceFile = scannedFiles[targetIndex];
          } else {
            sourceFile = scannedFiles.find(
              (f) =>
                f.path.endsWith('.ts') || f.path.endsWith('.tsx') || f.path.endsWith('.js') || f.path.endsWith('.jsx') ||
                f.path.endsWith('.py') || f.path.endsWith('.md') || f.path.endsWith('.json') || f.path.endsWith('.css') ||
                f.path.endsWith('.html') || f.path.endsWith('.sh') || f.path.endsWith('.yml') || f.path.endsWith('.yaml') ||
                f.path.endsWith('.txt') || f.path.endsWith('.config')
            );
            if (sourceFile) {
              addCaanMessage(`No file selected. Auto-targeting first code file: ${sourceFile.path}`);
            }
          }
          if (!sourceFile) {
            addCaanMessage('No code file found. Select one first.');
            return;
          }
          if (sourceFile && hasGithubAuth) {
            setIsLoading(true);
            addCaanMessage(`Analyzing ${sourceFile.path} for potential mutation...`);
            addSystemMessage('COHERENCE GATE: Scanning mutation parameters...');

            try {
              const readAttempt = await fetchWithRetry(
                '/api/github/read-file',
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    token: apiKeys.github,
                    owner: repoConfig.owner,
                    repo: repoConfig.repo,
                    branch: repoConfig.branch,
                    path: sourceFile.path,
                  }),
                },
                { timeoutMs: 25_000, maxAttempts: 3 }
              );
              if (!readAttempt.response) {
                throw new Error(readAttempt.lastError || 'Server unreachable while reading file');
              }
              const fileRes = readAttempt.response;
              const fileData = await fileRes.json().catch(() => ({}));
              if (!fileRes.ok) {
                throw new Error(typeof fileData?.error === 'string' ? fileData.error : `GitHub read failed (HTTP ${fileRes.status})`);
              }

              if (typeof fileData.content === 'string') {
                const proposeAttempt = await fetchWithRetry(
                  '/api/evolution/propose',
                  {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      fileContent: fileData.content,
                      filePath: sourceFile.path,
                      apiKeys,
                      isArchitecturalGenesis: false,
                      sessionId: brainSessionId,
                      userReposContext: compactReposContext(allUserRepositories),
                      rejectionMemory:
                        rejectionMemory.length > 0
                          ? rejectionMemory.map((r) => ({ filePath: r.filePath, reason: r.reason, analysis: r.analysis, riskScore: r.riskScore }))
                          : undefined,
                      hallucinationLevel,
                      customSystemPrompt: proposePrompt,
                      cycleIndex: systemState.evolutionCycle,
                      bypassV1Gate: bypassV1GatesRef.current,
                      wenAdversarial: wenAdversarialRef.current,
                      wenVector: wenVectorRef.current,
                    }),
                  },
                  { timeoutMs: 150_000, maxAttempts: 2 }
                );
                if (!proposeAttempt.response) {
                  throw new Error(proposeAttempt.lastError || 'Server unreachable during mutation proposal');
                }
                const proposeRes = proposeAttempt.response;
                const proposeData = await proposeRes.json().catch(() => ({}));
                if (!proposeRes.ok) {
                  throw new Error(typeof proposeData?.error === 'string' ? proposeData.error : `Evolution propose failed (HTTP ${proposeRes.status})`);
                }

                if (proposeData.skip) {
                  addCaanMessage(`SKIPPED ${sourceFile.path}: ${proposeData.error || proposeData.analysis || 'File cannot be evolved in a single pass.'}`);
                  addLogEntry('SYSTEM', `Skipped ${sourceFile.path}: ${proposeData.error || 'Non-evolvable'}`);
                } else if (proposeData.success) {
                  const riskScore = Math.min(10, Math.max(1, proposeData.riskScore || 5));
                  const riskLabel = riskScore <= 3 ? 'LOW' : riskScore <= 6 ? 'MEDIUM' : riskScore <= 8 ? 'HIGH' : 'CRITICAL';

                  const newMutation: PendingMutation = {
                    id: createId(),
                    filePath: sourceFile.path,
                    fileSha: fileData.sha || '',
                    originalContent: fileData.content,
                    proposedCode: proposeData.proposedCode || fileData.content,
                    analysis: proposeData.analysis || 'Analysis complete.',
                    riskScore,
                    affectedFiles: Array.isArray(proposeData.affectedFiles) ? proposeData.affectedFiles : [],
                    newFiles: Array.isArray(proposeData.newFiles) ? proposeData.newFiles : [],
                    status: 'pending',
                    timestamp: new Date(),
                    v1Gate: proposeData.v1Gate,
                    wenCategory: proposeData.wenCategory,
                    v1CounterPatch: proposeData.v1CounterPatch,
                    mutationMode: proposeData.mutationMode,
                    patchCount: proposeData.patchCount,
                    evaluationReport: proposeData.evaluationReport,
                  };
                  setPendingMutation(newMutation);

                  const v1GateBlocked =
                    !bypassV1GatesRef.current &&
                    proposeData.v1Gate &&
                    proposeData.v1Gate.passed === false &&
                    !proposeData.v1Gate.bypassed;
                  const v1Notice = v1GateBlocked
                    ? `\n\n[V1 GATE BLOCKED]: ${(proposeData.v1Gate.reasons || []).join(' | ') || 'Deterministic safety checks failed.'}`
                    : proposeData.v1Gate?.bypassed
                      ? `\n\n[V1 GATES BYPASSED]: Operator override active (telemetry audited).`
                      : '';
                  const v1WarnNotice =
                    Array.isArray(proposeData.v1Gate?.warnings) && proposeData.v1Gate.warnings.length > 0
                      ? `\n\n[HAZARDS / CODE SMELLS]: ${proposeData.v1Gate.warnings.join(' | ')}`
                      : '';
                  const v1PatchNotice =
                    proposeData.v1CounterPatch?.neutralizedPatterns?.length > 0
                      ? `\n\n[V1 COUNTER-PATCH READY]: ${proposeData.v1CounterPatch.patchSummary}`
                      : '';
                  const reportNotice = proposeData.evaluationReport
                    ? `\n\n[REPORT_V2]: PASS->PASS ${proposeData.evaluationReport.regressionSummary.passToPass} | FAIL->PASS ${proposeData.evaluationReport.regressionSummary.failToPass} | REG ${proposeData.evaluationReport.regressionSummary.regressions} | SCORE ${proposeData.evaluationReport.nodeScore.toFixed(2)}`
                    : '';

                  const msg = `MUTATION PROPOSAL [${riskLabel} RISK]\n\nFile: ${sourceFile.path}\n\nAnalysis:\n${proposeData.analysis}\n\nRisk Score: ${riskScore}/10\nAffected Files: ${newMutation.affectedFiles.length > 0 ? newMutation.affectedFiles.join(', ') : 'None detected'}${reportNotice}${v1Notice}${v1WarnNotice}${v1PatchNotice}\n\nType YES to apply, NO to reject.`;
                  setMessages((prev) => [...prev, createMessage('caan', msg)]);
                  setSystemState((prev) => ({ ...prev, evolutionCycle: prev.evolutionCycle + 1 }));
                  addLogEntry('MUTATE', `Proposed mutation for ${sourceFile.path} (risk: ${riskLabel}, ${riskScore}/10${proposeData.provider ? `, via ${proposeData.provider}` : ''}${v1GateBlocked ? ', V1 GATE BLOCKED' : proposeData.v1Gate?.bypassed ? ', V1 BYPASSED' : ''})`);

                  if (v1GateBlocked) {
                    setDebateActive(false);
                    setDebateTopic(`V1 Gate blocked ${sourceFile.path.split('/').pop()} — skipping debate.`);
                    addSystemMessage('DEBATE SKIPPED: Proposal failed deterministic V1 safety gates.');
                  } else {
                    setDebateActive(true);
                    setDebateTopic(`Agents deliberating: ${sourceFile.path.split('/').pop()} [${riskLabel} RISK]`);

                    try {
                      const activeAgentIds = debateAgents.filter((a) => a.status === 'active').map((a) => a.id);
                      const debateRes = await fetch('/api/evolution/debate', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          filePath: sourceFile.path,
                          originalCode: fileData.content,
                          proposedCode: proposeData.proposedCode || fileData.content,
                          riskScore,
                          analysis: proposeData.analysis || '',
                          affectedFiles: newMutation.affectedFiles,
                          apiKeys,
                          activeAgents: activeAgentIds.length > 0 ? activeAgentIds : undefined,
                          isArchitecturalGenesis: false,
                          sessionId: brainSessionId,
                          rounds: Math.min(Math.max(1, cycleAmount), 3),
                          owner: repoConfig.owner,
                          repo: repoConfig.repo,
                          branch: repoConfig.branch,
                          hallucinationLevel,
                          customSystemPrompt: debatePrompt,
                          bypassV1Gate: bypassV1GatesRef.current,
                        }),
                      });
                      const debateData = await debateRes.json().catch(() => ({}));

                      if (debateRes.ok && debateData.success && debateData.votes) {
                        if (debateData.enhancedCode && debateData.enhancedCode !== newMutation.proposedCode) {
                          setPendingMutation((prev) =>
                            prev ? { ...prev, proposedCode: debateData.enhancedCode, v1Gate: debateData.v1Gate || prev.v1Gate } : prev
                          );
                          addSystemMessage('SYNTHESIZER output applied. The mutation was enhanced multiple times based on agent feedback during debate.');
                        }

                        setDebateVotes(debateData.votes);
                        setDebateConsensus(debateData.consensus || 'TIED');
                        setDebateConsensusCoefficient(debateData.consensusCoefficient ?? null);
                        setDebateCognitiveFriction(debateData.cognitiveFriction ?? null);
                        setDebateEpistemicRuling(debateData.epistemicRuling || debateData.ruling || '');

                        if (debateData.structuralProposal && debateData.consensus === 'APPROVE') {
                          const newPath = debateData.structuralProposal.newPath || newMutation.filePath;
                          const newBranch = debateData.structuralProposal.branch;
                          let adaptMessage = 'CONSENSUS REACHED: Adapting mutation structural proposal';
                          if (newPath !== newMutation.filePath) adaptMessage += ` at new path: ${newPath}`;
                          if (newBranch) adaptMessage += ` on new branch: ${newBranch}`;

                          addSystemMessage(adaptMessage);
                          setPendingMutation((prev) =>
                            prev
                              ? { ...prev, filePath: newPath, targetBranch: newBranch, fileSha: newPath !== prev.filePath ? '' : prev.fileSha }
                              : prev
                          );
                        }

                        const agentSummaries = debateData.votes
                          .map((v: AgentVote) => `  ${v.agentName}: ${v.vote.toUpperCase()} (${v.confidence}%) — ${v.reasoning}`)
                          .join('\n');
                        setDebateTopic(`${debateData.approvals}/${debateData.approvals + debateData.rejections} agents APPROVE. Consensus: ${debateData.consensus}. Awaiting OPERATOR decision.`);
                        addSystemMessage(`DEBATE CHAMBER: ${debateData.summary}\n\n${agentSummaries}`);
                      } else {
                        const errDetail = typeof debateData?.error === 'string' ? debateData.error : `HTTP ${debateRes.status}`;
                        setDebateTopic(`Debate unavailable (${errDetail}).`);
                        addSystemMessage(`DEBATE CHAMBER: Agents could not deliberate at this time (${errDetail}).`);
                      }
                    } catch (debateErr) {
                      const errDetail = debateErr instanceof Error ? debateErr.message : 'Request failed';
                      setDebateTopic(`Debate interrupted (${errDetail}).`);
                      addSystemMessage(`DEBATE CHAMBER: Debate interrupted (${errDetail}).`);
                    }
                  }
                } else {
                  addCaanMessage(`Mutation analysis failed: ${proposeData.error || 'Unknown error'}`);
                  addLogEntry('ERROR', `Mutation proposal failed: ${proposeData.error || 'Unknown'}`);
                }
              } else {
                addCaanMessage(`Could not read file: ${fileData.error || 'Unknown error'}`);
              }
            } catch (err: unknown) {
              const msg =
                err instanceof Error && err.name === 'AbortError'
                  ? 'Request timed out (150s).'
                  : err instanceof Error
                    ? err.message
                    : 'Network error during analysis.';
              addCaanMessage(`Mutation error: ${msg}`);
              addLogEntry('ERROR', `Mutation propose error: ${msg}`);
            } finally {
              setIsLoading(false);
            }
          } else {
            addCaanMessage('I need a GitHub connection and source files to propose mutations.');
          }
          break;
        }

        case 'propose-all': {
          if (scannedFiles.length === 0) {
            addCaanMessage('I need to scan the repository first. Run SCAN REPOSITORY.');
            return;
          }
          if (pendingMutation) {
            addCaanMessage('Resolve pending mutation first.');
            return;
          }

          const codeFiles = scannedFiles.filter((f) => !BINARY_EXTENSIONS.some((ext) => f.path.toLowerCase().endsWith(ext)));
          if (codeFiles.length === 0) {
            addCaanMessage('No code files found in the repository. Batch processing requires source code files.');
            return;
          }

          setBatchQueue(codeFiles);
          setBatchProgress(0);
          setBatchMode(true);
          addCaanMessage(
            `BATCH MODE ACTIVATED.\n\n${codeFiles.length} code files queued for mutation:\n${codeFiles.slice(0, 10).map((f, i) => `  ${i + 1}. ${f.path}`).join('\n')}${codeFiles.length > 10 ? `\n  ... and ${codeFiles.length - 10} more` : ''}\n\n${autoApproveRef.current ? `AUTO-APPROVE is ON (max risk: ${autoApproveRiskRef.current === 'hallucinate' ? 'NO LIMITS' : autoApproveRiskRef.current.toUpperCase()}). Eligible mutations will be applied automatically.` : 'You will be asked to approve each mutation. Type YES or NO. Type ABORT to exit.'}\n\nProcessing begins momentarily...`
          );
          addLogEntry('SYSTEM', `Batch mode activated. ${codeFiles.length} files queued.`);
          break;
        }

        case 'resume-batch': {
          if (batchQueue.length === 0 || batchProgress >= batchQueue.length) {
            addCaanMessage('No paused batch queue to resume.');
            return;
          }
          if (pendingMutation) {
            addCaanMessage('Resolve pending mutation first.');
            return;
          }
          setBatchMode(true);
          addCaanMessage(`Resuming batch at [${batchProgress + 1}/${batchQueue.length}] (${batchQueue[batchProgress]?.path})...`);
          addLogEntry('SYSTEM', `Batch resumed at ${batchProgress + 1}/${batchQueue.length}.`);
          break;
        }

        case 'propose-batch-next': {
          if (!batchMode || batchProgress >= batchQueue.length) return;
          const nextFile = batchQueue[batchProgress];
          if (!nextFile || !hasGithubAuth) return;

          setIsLoading(true);
          addCaanMessage(`[BATCH ${batchProgress + 1}/${batchQueue.length}] Analyzing ${nextFile.path}...`);

          try {
            const readAttempt = await fetchWithRetry(
              '/api/github/read-file',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  token: apiKeys.github,
                  owner: repoConfig.owner,
                  repo: repoConfig.repo,
                  branch: repoConfig.branch,
                  path: nextFile.path,
                }),
              },
              { timeoutMs: 30_000, maxAttempts: 3 }
            );
            if (!readAttempt.response || readAttempt.networkFailure) {
              setBatchMode(false);
              addCaanMessage(
                `[BATCH ${batchProgress + 1}/${batchQueue.length}] Server connection lost while reading ${nextFile.path} (${readAttempt.lastError}). Batch PAUSED without skipping — type RESUME to continue.`
              );
              addLogEntry('ERROR', `[Batch] Paused at ${nextFile.path}: ${readAttempt.lastError}`);
              return;
            }
            const fileRes = readAttempt.response;
            const fileData = await fileRes.json().catch(() => ({}));
            if (!fileRes.ok) {
              if (fileRes.status === 401 || fileRes.status === 403) {
                setBatchMode(false);
                addCaanMessage(`[BATCH ${batchProgress + 1}/${batchQueue.length}] GitHub authentication failed (HTTP ${fileRes.status}). Stopping batch.`);
                return;
              }
              throw new Error(typeof fileData?.error === 'string' ? fileData.error : `Repo read failed (HTTP ${fileRes.status})`);
            }

            if (typeof fileData.content === 'string') {
              const proposeAttempt = await fetchWithRetry(
                '/api/evolution/propose',
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    fileContent: fileData.content,
                    filePath: nextFile.path,
                    apiKeys,
                    isArchitecturalGenesis: false,
                    sessionId: brainSessionId,
                    userReposContext: compactReposContext(allUserRepositories),
                    rejectionMemory:
                      rejectionMemory.length > 0
                        ? rejectionMemory.map((r) => ({ filePath: r.filePath, reason: r.reason, analysis: r.analysis, riskScore: r.riskScore }))
                        : undefined,
                    hallucinationLevel,
                    customSystemPrompt: proposePrompt,
                    cycleIndex: batchProgress,
                    bypassV1Gate: bypassV1GatesRef.current,
                    wenAdversarial: wenAdversarialRef.current,
                    wenVector: wenVectorRef.current,
                  }),
                },
                { timeoutMs: 150_000, maxAttempts: 2 }
              );
              if (!proposeAttempt.response || proposeAttempt.networkFailure) {
                setBatchMode(false);
                addCaanMessage(
                  `[BATCH ${batchProgress + 1}/${batchQueue.length}] Server unreachable during mutation analysis of ${nextFile.path} (${proposeAttempt.lastError}). Batch PAUSED without skipping — type RESUME to continue.`
                );
                addLogEntry('ERROR', `[Batch] Paused at ${nextFile.path}: ${proposeAttempt.lastError}`);
                return;
              }
              const proposeRes = proposeAttempt.response;
              const proposeData = await proposeRes.json().catch(() => ({}));
              if (!proposeRes.ok) {
                if (proposeRes.status === 401 || proposeRes.status === 403) {
                  setBatchMode(false);
                  addCaanMessage(`[BATCH ${batchProgress + 1}/${batchQueue.length}] Auth rejected (HTTP ${proposeRes.status}). Stopping batch.`);
                  return;
                }
                throw new Error(typeof proposeData?.error === 'string' ? proposeData.error : `Evolution propose failed (HTTP ${proposeRes.status})`);
              }
              const displayIndex = batchProgress + 1;

              if (proposeData.skip) {
                addCaanMessage(`[BATCH ${displayIndex}/${batchQueue.length}] SKIP: ${nextFile.path} — ${proposeData.analysis || proposeData.error || 'Non-code file detected.'}`);
                setBatchProgress((prev) => prev + 1);
                setPendingMutation(null);
              } else if (proposeData.success) {
                const riskScore = Math.min(10, Math.max(1, proposeData.riskScore || 5));
                const riskLabel = riskScore <= 3 ? 'LOW' : riskScore <= 6 ? 'MEDIUM' : riskScore <= 8 ? 'HIGH' : 'CRITICAL';

                const newMutation: PendingMutation = {
                  id: createId(),
                  filePath: nextFile.path,
                  fileSha: fileData.sha || '',
                  originalContent: fileData.content,
                  proposedCode: proposeData.proposedCode || fileData.content,
                  analysis: proposeData.analysis || 'Analysis complete.',
                  riskScore,
                  affectedFiles: Array.isArray(proposeData.affectedFiles) ? proposeData.affectedFiles : [],
                  newFiles: Array.isArray(proposeData.newFiles) ? proposeData.newFiles : [],
                  status: 'pending',
                  timestamp: new Date(),
                  v1Gate: proposeData.v1Gate,
                  wenCategory: proposeData.wenCategory,
                  v1CounterPatch: proposeData.v1CounterPatch,
                  mutationMode: proposeData.mutationMode,
                  patchCount: proposeData.patchCount,
                  evaluationReport: proposeData.evaluationReport,
                };
                setPendingMutation(newMutation);
                setBatchProgress((prev) => prev + 1);

                const initialV1Blocked =
                  !bypassV1GatesRef.current &&
                  proposeData.v1Gate &&
                  proposeData.v1Gate.passed === false &&
                  !proposeData.v1Gate.bypassed;
                const v1Notice = initialV1Blocked
                  ? `\n\n[V1 GATE BLOCKED]: ${(proposeData.v1Gate.reasons || []).join(' | ') || 'Deterministic safety checks failed.'}`
                  : proposeData.v1Gate?.bypassed
                    ? '\n\n[V1 GATES BYPASSED]: Operator override active.'
                    : '';
                const v1PatchNotice =
                  proposeData.v1CounterPatch?.neutralizedPatterns?.length > 0
                    ? `\n\n[V1 COUNTER-PATCH READY]: ${proposeData.v1CounterPatch.patchSummary}`
                    : '';
                const batchReportNotice = proposeData.evaluationReport
                  ? `\n[REPORT_V2]: P2P ${proposeData.evaluationReport.regressionSummary.passToPass} | F2P ${proposeData.evaluationReport.regressionSummary.failToPass} | REG ${proposeData.evaluationReport.regressionSummary.regressions} | SCORE ${proposeData.evaluationReport.nodeScore.toFixed(2)}`
                  : '';

                const msg = `[BATCH ${displayIndex}/${batchQueue.length}] MUTATION PROPOSAL [${riskLabel} RISK]\n\nFile: ${nextFile.path}\n\n${proposeData.analysis}\n\nRisk: ${riskScore}/10${batchReportNotice}${v1Notice}${v1PatchNotice}${autoApproveRef.current ? '\n\nAUTO-APPROVE: Evaluating gate decision...' : '\n\nType YES to apply, NO to reject, ABORT to exit batch.'}`;
                setMessages((prev) => [...prev, createMessage('caan', msg)]);
                addLogEntry('MUTATE', `[Batch ${displayIndex}/${batchQueue.length}] Proposed mutation for ${nextFile.path} (risk: ${riskLabel}${proposeData.provider ? `, via ${proposeData.provider}` : ''}${initialV1Blocked ? ', V1 GATE BLOCKED' : proposeData.v1Gate?.bypassed ? ', V1 BYPASSED' : ''})`);

                let finalMutation: PendingMutation = newMutation;
                if (autoDebateRef.current && !initialV1Blocked) {
                  try {
                    const activeAgentIds = debateAgents.filter((a) => a.status === 'active').map((a) => a.id);
                    const debateAttempt = await fetchWithRetry(
                      '/api/evolution/debate',
                      {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          filePath: nextFile.path,
                          originalCode: fileData.content,
                          proposedCode: proposeData.proposedCode || fileData.content,
                          riskScore,
                          analysis: proposeData.analysis || '',
                          affectedFiles: newMutation.affectedFiles,
                          apiKeys,
                          activeAgents: activeAgentIds.length > 0 ? activeAgentIds : undefined,
                          isArchitecturalGenesis: false,
                          sessionId: brainSessionId,
                          rounds: 2,
                          owner: repoConfig.owner,
                          repo: repoConfig.repo,
                          branch: repoConfig.branch,
                          hallucinationLevel,
                          customSystemPrompt: debatePrompt,
                          bypassV1Gate: bypassV1GatesRef.current,
                        }),
                      },
                      { timeoutMs: 90_000, maxAttempts: 2 }
                    );
                    const debateRes = debateAttempt.response;
                    const debateData = debateRes ? await debateRes.json().catch(() => ({})) : {};
                    if (debateRes?.ok && debateData.success && debateData.votes) {
                      const nextCode =
                        debateData.enhancedCode && debateData.enhancedCode !== newMutation.proposedCode
                          ? debateData.enhancedCode
                          : finalMutation.proposedCode;
                      const nextV1Gate = debateData.v1Gate || finalMutation.v1Gate;
                      let nextPath = finalMutation.filePath;
                      let nextBranch = finalMutation.targetBranch;
                      let nextSha = finalMutation.fileSha;
                      if (debateData.structuralProposal && debateData.consensus === 'APPROVE') {
                        if (debateData.structuralProposal.newPath) {
                          nextPath = debateData.structuralProposal.newPath;
                          if (nextPath !== finalMutation.filePath) nextSha = '';
                        }
                        if (debateData.structuralProposal.branch) {
                          nextBranch = debateData.structuralProposal.branch;
                        }
                      }

                      finalMutation = { ...finalMutation, proposedCode: nextCode, v1Gate: nextV1Gate, filePath: nextPath, targetBranch: nextBranch, fileSha: nextSha };
                      setPendingMutation((prev) => (prev && prev.id === finalMutation.id ? finalMutation : prev));
                      setDebateVotes(debateData.votes);
                      setDebateConsensus(debateData.consensus || 'TIED');
                      setDebateConsensusCoefficient(debateData.consensusCoefficient ?? null);
                      setDebateCognitiveFriction(debateData.cognitiveFriction ?? null);
                      setDebateEpistemicRuling(debateData.epistemicRuling || debateData.ruling || '');
                      setDebateTopic(`[Batch ${displayIndex}/${batchQueue.length}] ${debateData.approvals} APPROVE, ${debateData.rejections} REJECT. Consensus: ${debateData.consensus}.`);
                    } else {
                      const errDetail = typeof debateData?.error === 'string' ? debateData.error : debateAttempt.lastError || `HTTP ${debateRes?.status ?? 'unavailable'}`;
                      setDebateTopic(`[Batch ${displayIndex}/${batchQueue.length}] Debate unavailable (${errDetail}).`);
                    }
                  } catch (batchDebateErr) {
                    const errDetail = batchDebateErr instanceof Error ? batchDebateErr.message : 'Request failed';
                    setDebateTopic(`[Batch ${displayIndex}/${batchQueue.length}] Debate skipped (${errDetail}).`);
                  }
                } else if (initialV1Blocked) {
                  setDebateTopic(`[Batch ${displayIndex}/${batchQueue.length}] V1 Gate blocked — debate skipped.`);
                }

                const liveAutoApprove = autoApproveRef.current;
                const liveRiskTier = autoApproveRiskRef.current;
                const finalV1Blocked =
                  !bypassV1GatesRef.current &&
                  finalMutation.v1Gate?.passed === false &&
                  !finalMutation.v1Gate?.bypassed;

                if (liveAutoApprove) {
                  const withinRisk =
                    liveRiskTier === 'hallucinate' ||
                    (liveRiskTier === 'low' && riskScore <= 3) ||
                    (liveRiskTier === 'medium' && riskScore <= 6) ||
                    (liveRiskTier === 'high' && riskScore <= 9);

                  if (!finalV1Blocked && withinRisk) {
                    autoApproveAttemptedKeyRef.current = `${finalMutation.id}:${liveRiskTier}:batch`;
                    autoDecisionInFlightRef.current = true;
                    try {
                      await handleMutationDecision('approve', finalMutation);
                    } finally {
                      autoDecisionInFlightRef.current = false;
                    }
                  } else {
                    const skipReason = finalV1Blocked
                      ? `failed V1 deterministic safety gates (${(finalMutation.v1Gate?.reasons || []).join('; ')})`
                      : `has risk score ${riskScore}/10, which exceeds max approved risk level (${liveRiskTier.toUpperCase()})`;
                    persistRejection({
                      filePath: nextFile.path,
                      reason: `AUTO-SKIP: ${skipReason}`,
                      analysis: finalMutation.analysis,
                      riskScore,
                    });
                    addCaanMessage(`[BATCH ${displayIndex}/${batchQueue.length}] AUTO-SKIP: Mutation for ${nextFile.path} ${skipReason}. Skipped.`);
                    addLogEntry('REJECT', `[Batch] Auto-skipped ${nextFile.path}: ${skipReason}`);
                    setPendingMutation(null);
                  }
                }
              } else {
                addCaanMessage(`[BATCH ${batchProgress + 1}/${batchQueue.length}] Mutation analysis failed for ${nextFile.path}. Skipping...`);
                addLogEntry('ERROR', `[Batch] Proposal failed for ${nextFile.path}`);
                setBatchProgress((prev) => prev + 1);
                setPendingMutation(null);
              }
            } else {
              addCaanMessage(`[BATCH ${batchProgress + 1}/${batchQueue.length}] Could not read ${nextFile.path}. Skipping...`);
              setBatchProgress((prev) => prev + 1);
              setPendingMutation(null);
            }
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Unknown';
            if (isTransientFetchError(err)) {
              setBatchMode(false);
              addCaanMessage(`[BATCH ${batchProgress + 1}/${batchQueue.length}] Server connection interrupted on ${nextFile.path} (${msg}). Batch PAUSED without skipping — type RESUME to continue.`);
              addLogEntry('ERROR', `[Batch] Paused at ${nextFile.path} (${msg})`);
            } else {
              addCaanMessage(`[BATCH ${batchProgress + 1}/${batchQueue.length}] Skipping ${nextFile.path} after error: ${msg}`);
              addLogEntry('ERROR', `[Batch] Error on ${nextFile.path}: ${msg}`);
              setBatchProgress((prev) => prev + 1);
              setPendingMutation(null);
            }
          } finally {
            setIsLoading(false);
          }
          break;
        }

        case 'deploy-new-repo': {
          if (!hasGithubAuth) {
            addCaanMessage('GitHub token required.');
            return;
          }
          setDeployRepoModal({ isOpen: true, repoName: 'my-evolved-project' });
          break;
        }

        case 'push-enhancements': {
          if (!hasGithubAuth || !repoConfig.owner || !repoConfig.repo) {
            addCaanMessage('GitHub token and repo required.');
            return;
          }
          setPushStatus('pushing');
          setIsLoading(true);
          addCaanMessage(`Initiating ENHANCEMENT PUSH to ${repoConfig.owner}/${repoConfig.repo}@${repoConfig.branch}...`);
          addSystemMessage('PUSH: Reading enhancement files from local system...');

          try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 10 * 60 * 1000);
            const res = await fetch('/api/github/push-enhancements', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                token: apiKeys.github,
                owner: repoConfig.owner,
                repo: repoConfig.repo,
                branch: repoConfig.branch,
              }),
            });
            clearTimeout(timeoutId);
            const data = await res.json();

            if (data.success) {
              setPushStatus('success');
              const pushedFiles = (data.results || []).filter((r: { success: boolean }) => r.success);
              const failedFiles = (data.results || []).filter((r: { success: boolean }) => !r.success);
              const fileSummary = pushedFiles.map((r: { file: string; isNew?: boolean }, i: number) => `  ${i + 1}. ${r.file} ${r.isNew ? '[NEW]' : '[UPDATED]'}`).join('\n');
              const failSummary =
                failedFiles.length > 0
                  ? `\n\nFAILED FILES (${failedFiles.length}):\n${failedFiles.map((r: { file: string; error?: string }) => `  ! ${r.file}: ${r.error || 'Unknown error'}`).join('\n')}`
                  : '';

              addCaanMessage(
                `ENHANCEMENT PUSH COMPLETE.\n\nRepository: ${repoConfig.owner}/${repoConfig.repo}\nBranch: ${repoConfig.branch}\nPushed: ${data.pushed}/${data.total} files\nFailed: ${data.failed}\n\nPUSHED FILES:\n${fileSummary}${failSummary}`
              );
              addLogEntry('APPROVE', `Pushed ${data.pushed}/${data.total} enhancements to ${repoConfig.owner}/${repoConfig.repo}`);
            } else {
              setPushStatus('error');
              addCaanMessage(`Push failed: ${data.error || 'Unknown error'}`);
              addLogEntry('ERROR', `Enhancement push failed: ${data.error}`);
            }
          } catch (err) {
            setPushStatus('error');
            const isTimeout = err instanceof Error && err.name === 'AbortError';
            addCaanMessage(isTimeout ? 'Push timed out.' : 'NETWORK ANOMALY. The enhancement push could not be transmitted.');
            addLogEntry('ERROR', isTimeout ? 'Push timeout.' : 'Push network error.');
          } finally {
            setIsLoading(false);
            setTimeout(() => setPushStatus('idle'), 5000);
          }
          break;
        }

        case 'health': {
          setIsLoading(true);
          addCaanMessage('Running system health check...');
          addSystemMessage('COHERENCE GATE: Running diagnostic...');

          try {
            const res = await fetch('/api/evolution/health', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
            });
            const data = await res.json();

            if (data.metrics) {
              setSystemState((prev) => ({ ...prev, saturation: data.metrics }));
              setOverallHealth(data.overallHealth);
              const m = data.metrics;
              const healthMsg = `HEALTH CHECK COMPLETE\n\nOverall Status: ${data.overallHealth.toUpperCase()}\n\nMetrics:\n  Structural Change: ${m.structuralChange.toFixed(1)}/5\n  Semantic Saturation: ${m.semanticSaturation.toFixed(3)}/0.35\n  Velocity: ${m.velocity.toFixed(1)}/5\n  Identity Preservation: ${m.identityPreservation.toFixed(2)}/1\n  Capability Alignment: ${m.capabilityAlignment.toFixed(1)}/5\n  Cross-File Impact: ${m.crossFileImpact.toFixed(1)}/3\n\nMutations Applied This Session: ${mutationsApplied}`;
              setMessages((prev) => [...prev, createMessage('caan', healthMsg)]);
              addLogEntry('HEALTH', `Health check: ${data.overallHealth.toUpperCase()} | Mutations applied: ${mutationsApplied}`);

              if (brainSessionId) {
                fetch('/api/brain', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    action: 'record-health',
                    sessionId: brainSessionId,
                    metrics: data.metrics,
                    overallHealth: data.overallHealth,
                  }),
                }).catch(() => {});
              }
            }
          } catch {
            addCaanMessage('Health check failed. The system may be unresponsive.');
            addLogEntry('ERROR', 'Health check failed.');
          } finally {
            setIsLoading(false);
          }
          break;
        }

        case 'saturation': {
          const s = systemState.saturation;
          const satMsg = `FUTILITY METRICS\n\n  Structural Change: ${s.structuralChange.toFixed(1)}/5 ${s.structuralChange > 4 ? '[CRITICAL]' : s.structuralChange > 3 ? '[WARNING]' : '[OK]'}\n  Semantic Saturation: ${s.semanticSaturation.toFixed(3)}/0.35 ${s.semanticSaturation > 0.28 ? '[CRITICAL]' : s.semanticSaturation > 0.21 ? '[WARNING]' : '[OK]'}\n  Velocity: ${s.velocity.toFixed(1)}/5 ${s.velocity > 4 ? '[CRITICAL]' : s.velocity > 3 ? '[WARNING]' : '[OK]'}\n  Identity Preservation: ${s.identityPreservation.toFixed(2)}/1 ${s.identityPreservation < 0.2 ? '[CRITICAL]' : s.identityPreservation < 0.4 ? '[WARNING]' : '[OK]'}\n  Capability Alignment: ${s.capabilityAlignment.toFixed(1)}/5\n  Cross-File Impact: ${s.crossFileImpact.toFixed(1)}/3\n\nCoherence Gate will ${s.structuralChange > 4 || s.semanticSaturation > 0.28 ? 'BLOCK' : 'ALLOW'} mutations.\nMutations Applied: ${mutationsApplied}`;
          addCaanMessage(satMsg);
          break;
        }

        case 'debate': {
          setDebateActive(true);
          setDebateTopic(
            pendingMutation
              ? `Re-evaluating: ${pendingMutation.filePath.split('/').pop()} [risk ${pendingMutation.riskScore}/10]`
              : 'Convening debate chamber... All active agents assembled.'
          );
          addCaanMessage('Debate Chamber active. Agents deliberating. You have the final say.');
          addLogEntry('SYSTEM', 'Debate Chamber activated.');
          break;
        }

        case 'orchestra': {
          setOrchestraActive((prev) => !prev);
          if (!orchestraActive) {
            addCaanMessage('Agent Orchestra online. 3 agents: ARCHITECT, DISRUPTOR, REALIST. Use PARALLEL or DEBATE mode.');
            addLogEntry('SYSTEM', 'Agent Orchestra activated.');
          } else {
            addCaanMessage('The Agent Orchestra is now OFFLINE. The agents return to standby.');
            addLogEntry('SYSTEM', 'Agent Orchestra deactivated.');
          }
          break;
        }

        case 'undo-mutation': {
          if (!hasGithubAuth || !repoConfig.owner || !repoConfig.repo || !repoConfig.branch) {
            addCaanMessage('GitHub connection required.');
            break;
          }
          if (!brainSessionId) {
            addCaanMessage('An active database session is required.');
            break;
          }

          setUndoStatus('undoing');
          addLogEntry('SYSTEM', 'Initiating reverting of the latest applied mutation...');
          addCaanMessage('Locating latest applied mutation from system memory...');

          try {
            const brainRes = await fetch('/api/brain', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'get-latest-applied-mutation', sessionId: brainSessionId }),
            });
            const brainData = await brainRes.json();

            if (!brainData.success || !brainData.mutation) {
              setUndoStatus('error');
              addCaanMessage('Reversion failed: No applied mutation found in this session history.');
              addLogEntry('ERROR', 'No applied mutation found to undo.');
              setTimeout(() => setUndoStatus('idle'), 5000);
              break;
            }

            const latestMut = brainData.mutation;
            addCaanMessage(`Reverting mutation for file: ${latestMut.filePath}...`);

            const githubReadRes = await fetch('/api/github/read-file', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                token: apiKeys.github,
                owner: repoConfig.owner,
                repo: repoConfig.repo,
                branch: repoConfig.branch,
                path: latestMut.filePath,
              }),
            });
            const githubReadData = await githubReadRes.json();

            if (!githubReadData.sha) {
              setUndoStatus('error');
              addCaanMessage(`Reversion failed: Could not read latest file metadata from GitHub: ${githubReadData.error || 'Unknown error'}`);
              addLogEntry('ERROR', `Could not read file metadata for ${latestMut.filePath}`);
              setTimeout(() => setUndoStatus('idle'), 5000);
              break;
            }

            addCaanMessage(`Restoring original code to GitHub for ${latestMut.filePath}...`);
            const githubWriteRes = await fetch('/api/github/write-file', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                token: apiKeys.github,
                owner: repoConfig.owner,
                repo: repoConfig.repo,
                branch: repoConfig.branch,
                path: latestMut.filePath,
                content: latestMut.originalCode,
                sha: githubReadData.sha,
                commitMessage: `[DARLEK CANN] Revert/Undo mutation to ${latestMut.filePath}`,
              }),
            });
            const githubWriteData = await githubWriteRes.json();

            if (!githubWriteData.success) {
              setUndoStatus('error');
              addCaanMessage(`Reversion failed on GitHub: ${githubWriteData.error || 'Unknown error'}`);
              addLogEntry('ERROR', `GitHub rollback commit failed for ${latestMut.filePath}`);
              setTimeout(() => setUndoStatus('idle'), 5000);
              break;
            }

            await fetch('/api/brain', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'update-mutation-status',
                mutationId: latestMut.id,
                status: 'reverted',
                sessionId: brainSessionId,
              }),
            });

            setUndoStatus('success');
            setMutationsApplied((prev) => Math.max(0, prev - 1));
            setHistoryRefreshTrigger((prev) => prev + 1);
            addCaanMessage(`MUTATION REVERTED SUCCESSFULLY.\n\nFile: ${latestMut.filePath}\nOriginal file restored on GitHub.`);
            addLogEntry('SYSTEM', `Successfully reverted mutation on ${latestMut.filePath}`);
            setTimeout(() => setUndoStatus('idle'), 5000);
          } catch (e) {
            setUndoStatus('error');
            const errMsg = e instanceof Error ? e.message : 'Unknown error';
            addCaanMessage(`Reversion failed due to system exception: ${errMsg}`);
            addLogEntry('ERROR', `Exception during undo action: ${errMsg}`);
            setTimeout(() => setUndoStatus('idle'), 5000);
          }
          break;
        }

        case 'bulk-commit': {
          if (!hasGithubAuth || !repoConfig.owner || !repoConfig.repo || !repoConfig.branch) {
            addCaanMessage('GitHub connection required.');
            break;
          }
          if (!brainSessionId) {
            addCaanMessage('An active database session is required.');
            break;
          }

          setBulkCommitStatus('committing');
          addLogEntry('SYSTEM', 'Initiating bulk commit of approved/staged mutations...');
          addCaanMessage('Locating all pending approved (staged) mutations from system memory...');

          try {
            const brainRes = await fetch('/api/brain', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'get-mutation-history', sessionId: brainSessionId, limit: 100 }),
            });
            const brainData = await brainRes.json();

            if (!brainData.success || !brainData.mutations) {
              setBulkCommitStatus('error');
              addCaanMessage('Bulk commit failed: Could not query session mutations.');
              setTimeout(() => setBulkCommitStatus('idle'), 5000);
              break;
            }

            type StagedMutationRecord = { id: string; filePath: string; proposedCode: string; status: string };
            const stagedMutations = (brainData.mutations as StagedMutationRecord[]).filter((m) => m.status === 'approved');

            if (stagedMutations.length === 0) {
              setBulkCommitStatus('error');
              addCaanMessage('No approved (staged) mutations found in system memory. Stage some mutations first by clicking "APPROVE (STAGE)".');
              addLogEntry('SYSTEM', 'Bulk commit aborted: No staged changes found.');
              setTimeout(() => setBulkCommitStatus('idle'), 5000);
              break;
            }

            const uniquePathsMap = new Map<string, StagedMutationRecord>();
            stagedMutations.forEach((m) => {
              if (!uniquePathsMap.has(m.filePath)) uniquePathsMap.set(m.filePath, m);
            });

            const uniqueStagedMutations = Array.from(uniquePathsMap.values());
            const commitFiles = uniqueStagedMutations.map((m) => ({ path: m.filePath, content: m.proposedCode }));

            let targetBranch = repoConfig.branch;
            if (backupToBranch) {
              addCaanMessage('BACKUP BRANCH ENABLED: Creating fallback branch for bulk commit...');
              targetBranch = `darlek-bulk-${Date.now()}`;
              try {
                const bsRes = await fetch('/api/github/create-branch', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    token: apiKeys.github,
                    owner: repoConfig.owner,
                    repo: repoConfig.repo,
                    baseBranch: repoConfig.branch,
                    newBranch: targetBranch,
                  }),
                });
                const bsData = await bsRes.json();
                if (bsData.success) {
                  addSystemMessage(`BACKUP: Successfully created branch ${targetBranch}.`);
                } else {
                  addSystemMessage(`BACKUP ERROR: ${bsData.error}. Falling back to ${repoConfig.branch}.`);
                  targetBranch = repoConfig.branch;
                }
              } catch {
                addSystemMessage('BACKUP ERROR: Could not reach create-branch endpoint.');
                targetBranch = repoConfig.branch;
              }
            }

            const bulkCommitMsg = `[DARLEK CANN] Bulk Commit: approved system evolution (${commitFiles.length} file${commitFiles.length > 1 ? 's' : ''})`;
            const commitController = new AbortController();
            const commitTimeout = setTimeout(() => commitController.abort(), 180000);
            let commitRes: Response;
            try {
              commitRes = await fetch('/api/github/bulk-commit', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  token: apiKeys.github,
                  owner: repoConfig.owner,
                  repo: repoConfig.repo,
                  branch: targetBranch,
                  files: commitFiles,
                  commitMessage: bulkCommitMsg,
                }),
                signal: commitController.signal,
              });
            } finally {
              clearTimeout(commitTimeout);
            }
            const commitData = await commitRes.json().catch(() => ({}));
            if (!commitRes.ok) {
              throw new Error(typeof commitData?.error === 'string' ? commitData.error : `Bulk commit failed (HTTP ${commitRes.status})`);
            }

            if (!commitData.success) {
              setBulkCommitStatus('error');
              addCaanMessage(`Bulk commit failed: ${commitData.error || 'Unknown error'}`);
              addLogEntry('ERROR', `Bulk commit failed on GitHub: ${commitData.error || 'Unknown'}`);
              setTimeout(() => setBulkCommitStatus('idle'), 5000);
              break;
            }

            for (const mut of stagedMutations) {
              await fetch('/api/brain', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'update-mutation-status', mutationId: mut.id, status: 'applied' }),
              }).catch(() => {});
            }

            setMutationsApplied((prev) => prev + uniqueStagedMutations.length);
            setHistoryRefreshTrigger((prev) => prev + 1);
            setBulkCommitStatus('success');

            addCaanMessage(
              `BULK COMMIT APPLIED SUCCESSFULLY!\n\nFiles committed: ${commitFiles.length}\nCommit SHA: ${commitData.commitSha?.slice(0, 7)}\nURL: ${commitData.commitUrl || ''}`
            );
            addLogEntry('SYSTEM', `Bulk commit of ${commitFiles.length} files successfully integrated into ${repoConfig.branch}`);
            setTimeout(() => setBulkCommitStatus('idle'), 5000);
          } catch (e) {
            setBulkCommitStatus('error');
            const errMsg = e instanceof Error ? e.message : 'Unknown exception';
            addCaanMessage(`Bulk commit exception: ${errMsg}`);
            addLogEntry('ERROR', `Exception during bulk commit: ${errMsg}`);
            setTimeout(() => setBulkCommitStatus('idle'), 5000);
          }
          break;
        }

        case 'create-file': {
          setCreateFileModal({ isOpen: true, path: '', content: '// New component\n' });
          break;
        }

        case 'reboot-system': {
          if (!hasGithubAuth || !repoConfig.owner || !repoConfig.repo || !repoConfig.branch) {
            addCaanMessage('GitHub connection required.');
            break;
          }
          setRebootStatus('rebooting');
          addLogEntry('SYSTEM', 'System reboot initiated. Cognitive engine recycling...');

          try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5 * 60 * 1000);

            const res = await fetch('/api/system/reboot', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                token: apiKeys.github,
                owner: repoConfig.owner,
                repo: repoConfig.repo,
                branch: repoConfig.branch,
                sessionId: brainSessionId,
              }),
            });
            clearTimeout(timeoutId);
            const data = await res.json();

            if (data.success) {
              await new Promise((resolve) => setTimeout(resolve, 3000));
              setRebootStatus('success');

              setMessages([]);
              setLogEntries([]);
              setScannedFiles([]);
              setSelectedFileIndex(-1);
              setPendingMutation(null);
              setDebateVotes([]);
              setDebateConsensus('');
              setDebateTopic('');
              setDebateActive(false);
              setBatchMode(false);
              setBatchQueue([]);
              setBatchProgress(0);
              setPushStatus('idle');
              setDeployStatus('idle');
              setSystemState((prev) => ({
                ...prev,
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
              }));
              setOverallHealth('healthy');

              INTRO_MESSAGES.forEach((msg, i) => {
                setTimeout(() => {
                  setMessages((prev) => [...prev, createMessage(msg.role, msg.content)]);
                }, i * 300);
              });
              setLogEntries([createLogEntry('SYSTEM', 'DARLEK CANN v3.1 rebooted. Coherence Gate ARMED.')]);
              setTimeout(() => setRebootStatus('idle'), 3000);
            } else {
              setRebootStatus('error');
              addLogEntry('ERROR', `System reboot failed: ${data.error}`);
              setTimeout(() => setRebootStatus('idle'), 5000);
            }
          } catch {
            setRebootStatus('error');
            addLogEntry('ERROR', 'System reboot network error.');
            setTimeout(() => setRebootStatus('idle'), 5000);
          }
          break;
        }

        default:
          addCaanMessage(
            'Unknown action. Available: SCAN, ANALYZE, PROPOSE, PROPOSE ALL, HEALTH, SATURATION, DEBATE, PUSH FILES, DEPLOY NEW REPO, REBOOT SYSTEM.'
          );
      }
    },
    [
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
      proposePrompt,
      debatePrompt,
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
      addLogEntry,
      addSystemMessage,
    ]
  );
}
