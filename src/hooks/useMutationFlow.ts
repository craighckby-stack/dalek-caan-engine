'use client';

import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { createId, createMessage, parseOwnerRepoInput } from '@/lib/page-utils';
import { hasSyntheticWenProbe, stripAllSyntheticWenProbes } from '@/lib/v1/wen-disruption';
import type {
  AgentVote,
  EvolutionLogEntry,
  Message,
  MutationTargetMode,
  PendingMutation,
  RejectionMemory,
  SystemState,
} from '@/lib/types';

interface UseMutationFlowParams {
  // Core Inputs
  tokenInput: string;
  ownerInput: string;
  repoInput: string;
  branchInput: string;
  brainSessionId: string;
  hallucinationLevel: number;

  // State Management
  systemState: SystemState;
  setSystemState: Dispatch<SetStateAction<SystemState>>;
  pendingMutation: PendingMutation | null;
  setPendingMutation: Dispatch<SetStateAction<PendingMutation | null>>;
  rejectionMemory: RejectionMemory[];
  setRejectionMemory: Dispatch<SetStateAction<RejectionMemory[]>>;
  messages?: Message[];
  setMessages: Dispatch<SetStateAction<Message[]>>;

  // UI/Control State
  autoApprove: boolean;
  autoApproveRef: MutableRefObject<boolean>;
  bypassV1GatesRef: MutableRefObject<boolean>;
  backupToBranchRef: MutableRefObject<boolean>;
  mutationTargetModeRef: MutableRefObject<MutationTargetMode>;
  setIsLoading: (val: boolean) => void;
  setBatchMode: (val: boolean) => void;
  setMutationsApplied: Dispatch<SetStateAction<number>>;
  setHistoryRefreshTrigger: Dispatch<SetStateAction<number>>;

  // Debate/Cognitive State
  setDebateVotes: Dispatch<SetStateAction<AgentVote[]>>;
  setDebateConsensus: (val: string) => void;

  // Debate/Cognitive State Controls
  setDebateConsensusCoefficient: (val: number | null) => void;
  setDebateCognitiveFriction: (val: number | null) => void;
  setDebateEpistemicRuling: (val: string) => void;
  setDebateTopic: (val: string) => void;

  // Messaging & Logging
  addCaanMessage: (content: string) => void;
  addSystemMessage: (content: string) => void;
  addLogEntry: (type: EvolutionLogEntry['type'], description: string) => void;
}

export function useMutationFlow(params: UseMutationFlowParams) {
  const {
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
  } = params;

  const runCoherenceGate = useCallback(
    async (
      riskScore: number,
      affectedFiles: string[],
      saturation: SystemState['saturation'],
      bypassGate?: boolean,
      codeCheck?: { filePath: string; originalCode: string; proposedCode: string },
      bypassV1Gate?: boolean
    ): Promise<{ passed: boolean; reason: string }> => {
      try {
        const res = await fetch('/api/evolution/coherence-gate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            riskScore,
            saturation,
            affectedFiles,
            bypassGate,
            bypassV1Gate,
            filePath: codeCheck?.filePath,
            originalCode: codeCheck?.originalCode,
            proposedCode: codeCheck?.proposedCode,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return {
            passed: false,
            reason:
              typeof data?.reason === 'string' && data.reason.trim()
                ? data.reason.trim()
                : `Coherence Gate HTTP ${res.status} failure.`,
          };
        }
        return {
          passed: Boolean(data?.passed),
          reason:
            typeof data?.reason === 'string' && data.reason.trim()
              ? data.reason.trim()
              : 'Coherence Gate rejected mutation.',
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Network error';
        return {
          passed: false,
          reason: `Could not reach Coherence Gate endpoint: ${msg}`,
        };
      }
    },
    []
  );

  const persistRejection = useCallback(
    (entry: { filePath: string; reason: string; analysis: string; riskScore: number }) => {
      const cleanReason = entry.reason.slice(0, 200);
      const rejection: RejectionMemory = {
        id: createId(),
        filePath: entry.filePath,
        reason: cleanReason,
        analysis: entry.analysis,
        riskScore: entry.riskScore,
        timestamp: new Date(),
      };
      setRejectionMemory((prev) => [rejection, ...prev].slice(0, 20));
      setHistoryRefreshTrigger((prev) => prev + 1);

      if (brainSessionId) {
        fetch('/api/brain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'record-rejection',
            sessionId: brainSessionId,
            filePath: entry.filePath,
            reason: cleanReason,
            analysis: entry.analysis,
            riskScore: entry.riskScore,
          }),
        }).catch(() => {});
      }
    },
    [brainSessionId, setRejectionMemory, setHistoryRefreshTrigger]
  );

  const applyMutation = useCallback(
    async (mutation: PendingMutation, currentBackupToBranch: boolean) => {
      const { apiKeys, repoConfig, connectionStatus } = systemState;
      const effectiveToken = (apiKeys.github || tokenInput || '').trim();
      const rawOwner = (repoConfig.owner || ownerInput || '').trim();
      const rawRepo = (repoConfig.repo || repoInput || '').trim();
      const parsedCombo = parseOwnerRepoInput(rawRepo) || parseOwnerRepoInput(rawOwner);
      const effectiveOwner = parsedCombo ? parsedCombo.owner : rawOwner;
      const effectiveRepo = parsedCombo ? parsedCombo.repo : rawRepo;
      const baseBranch = (repoConfig.branch || branchInput || 'main').trim() || 'main';
      const cleanFilePath = (mutation.filePath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
      const rawContentPayload =
        typeof mutation.proposedCode === 'string'
          ? mutation.proposedCode
          : String(mutation.originalContent ?? '');
      const candidateCleanPayload =
        hasSyntheticWenProbe(rawContentPayload)
          ? mutation.v1CounterPatch?.patchedCode && !hasSyntheticWenProbe(mutation.v1CounterPatch.patchedCode)
            ? mutation.v1CounterPatch.patchedCode
            : stripAllSyntheticWenProbes(rawContentPayload).code
          : rawContentPayload;
      const contentPayload = candidateCleanPayload;

      if (!effectiveToken && connectionStatus.github !== 'connected') {
        addCaanMessage('Mutation failed: GitHub token is missing or expired. Reconnect GitHub via SET TOKEN / CONFIGURE.');
        addLogEntry('ERROR', 'Mutation apply aborted: GitHub token missing.');
        setBatchMode(false);
        return;
      }

      if (!effectiveOwner || !effectiveRepo || !cleanFilePath) {
        addCaanMessage(
          `Mutation failed: Missing target coordinates (owner="${effectiveOwner}", repo="${effectiveRepo}", path="${cleanFilePath}").`
        );
        addLogEntry('ERROR', 'Mutation apply aborted: Invalid repo coordinates or path.');
        return;
      }

      const isSelfRepo =
        effectiveOwner.toLowerCase() === 'craighckby-stack' &&
        effectiveRepo.toLowerCase() === 'dalek-caan-engine';

      const shouldSiphonToSelf = !isSelfRepo && mutationTargetModeRef.current !== 'mutate-target';
      setIsLoading(true);

      if (shouldSiphonToSelf) {
        addCaanMessage(
          `SIPHON MODE (${effectiveOwner}/${effectiveRepo} is read-only): Extracting patterns & mutating DALEK CAAN instead of writing to ${effectiveOwner}/${effectiveRepo}...`
        );
        addSystemMessage(
          `REDIRECT TO SELF: Target repo untouched — writing only to craighckby-stack/dalek-caan-engine.`
        );
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 240000);
        try {
          const siphonRes = await fetch('/api/evolution/harvest-self', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              action: 'record',
              applySelf: true,
              token: effectiveToken,
              apiKeys: systemState.apiKeys,
              hallucinationLevel,
              owner: effectiveOwner,
              repo: effectiveRepo,
              branch: baseBranch,
              filePath: cleanFilePath,
              analysis: mutation.analysis,
              originalCode: mutation.originalContent,
              proposedCode: contentPayload,
              outcome: 'readonly-harvested',
              wenCategory: mutation.wenCategory,
              counterPatch: mutation.v1CounterPatch,
              riskScore: mutation.riskScore,
            }),
          });
          const siphonData = await siphonRes.json().catch(() => ({}));
          const safetyBlock: string | undefined = siphonData?.selfEnhanceReport?.blockedBySafety;
          const pushFailed: string | undefined =
            siphonData?.githubPushResult && siphonData.githubPushResult.success === false
              ? siphonData.githubPushResult.error || 'GitHub sync failed'
              : undefined;
          const effectiveError = siphonData?.error || safetyBlock || pushFailed;

          if (siphonRes.ok && siphonData.success && !effectiveError) {
            const mutatedCount = siphonData.selfEnhanceReport?.mutationsApplied ?? 0;
            const rawResults: Array<{
              filePath?: unknown;
              implementedIntoSystem?: unknown;
              skippedReason?: unknown;
              error?: unknown;
            }> = Array.isArray(siphonData.selfEnhanceReport?.results)
              ? siphonData.selfEnhanceReport.results
              : [];
            const mutatedFiles: string[] = Array.from(
              new Set(
                rawResults.flatMap((r) =>
                  Array.isArray(r.implementedIntoSystem)
                    ? r.implementedIntoSystem.filter((f): f is string => typeof f === 'string')
                    : []
                )
              )
            );
            const attemptNotes =
              mutatedCount === 0 && rawResults.length > 0
                ? `\nAttempted Targets: ${rawResults
                    .map((r) => {
                      const fp = typeof r.filePath === 'string' ? r.filePath : 'unknown';
                      const reason =
                        typeof r.error === 'string'
                          ? r.error
                          : typeof r.skippedReason === 'string'
                            ? r.skippedReason
                            : 'no-op';
                      return `${fp} (${reason})`;
                    })
                    .join('; ')}`
                : '';
            const pushSha = siphonData.githubPushResult?.commitSha?.slice(0, 7) || '';
            const hazards = Array.isArray(siphonData.hazardTags) && siphonData.hazardTags.length > 0
              ? `\nHazard Audit: ${siphonData.hazardTags.join(', ')}`
              : '';
            const patterns = Array.isArray(siphonData.insight?.patternsLearned) && siphonData.insight.patternsLearned.length > 0
              ? `\nPatterns Extracted: ${siphonData.insight.patternsLearned.join('; ')}`
              : '';
            if (mutatedCount > 0) {
              setMutationsApplied((prev) => prev + mutatedCount);
            }
            setHistoryRefreshTrigger((prev) => prev + 1);
            setPendingMutation(null);
            setDebateVotes([]);
            setDebateConsensus('');
            setDebateConsensusCoefficient(null);
            setDebateCognitiveFriction(null);
            setDebateEpistemicRuling('');
            setDebateTopic('Insight siphoned into DALEK CAAN. Awaiting next cycle.');
            addCaanMessage(
              `SIPHON COMPLETE (external repo untouched).\n\nSource: ${effectiveOwner}/${effectiveRepo}:${cleanFilePath}\nDalek Caan Files Mutated: ${mutatedCount}${mutatedFiles.length > 0 ? ` (${mutatedFiles.join(', ')})` : ''}${attemptNotes}${pushSha ? `\nDalek Caan Commit: ${pushSha}` : ''}${patterns}${hazards}`
            );
            addLogEntry(
              'APPROVE',
              `Siphoned ${effectiveOwner}/${effectiveRepo}:${cleanFilePath} -> ${mutatedCount} Dalek Caan self-mutation(s)${mutatedFiles.length > 0 ? ` [${mutatedFiles.join(', ')}]` : ''}${pushSha ? ` (${pushSha})` : ''}`
            );
          } else {
            const errMsg = effectiveError || `HTTP ${siphonRes.status} siphon failure`;
            addCaanMessage(`Siphon-to-self failed: ${errMsg}`);
            addLogEntry('ERROR', `Siphon-to-self failed: ${errMsg}`);
            setPendingMutation(null);
            setDebateVotes([]);
            setDebateConsensus('');
          }
        } catch (err: unknown) {
          const msg =
            err instanceof Error && err.name === 'AbortError'
              ? 'Siphon request timed out after 240s'
              : err instanceof Error
                ? err.message
                : 'Unknown error';
          addCaanMessage(`NETWORK ANOMALY during siphon-to-self: ${msg}`);
          addLogEntry('ERROR', `Siphon-to-self network error: ${msg}`);
        } finally {
          clearTimeout(timeoutId);
          setIsLoading(false);
        }
        return;
      }

      if (
        contentPayload.trim().length > 0 &&
        typeof mutation.originalContent === 'string' &&
        contentPayload.trim() === mutation.originalContent.trim()
      ) {
        setIsLoading(false);
        setPendingMutation(null);
        addSystemMessage(
          `V1 COUNTER-PATCH GUARD: Skipping remote commit for ${cleanFilePath} because stripping synthetic/no-op changes restored baseline (zero functional diff).`
        );
        addLogEntry('REJECT', `Skipped zero-diff remote commit for ${cleanFilePath} after V1 probe cleanup.`);
        return;
      }

      let targetBranch = baseBranch;
      let needsBranchCreation = false;

      if (currentBackupToBranch) {
        addCaanMessage('BACKUP BRANCH ENABLED: Creating fallback branch before mutation...');
        targetBranch = `dalek-backup-${Date.now()}`;
        needsBranchCreation = true;
      } else if (mutation.targetBranch && mutation.targetBranch.trim() && mutation.targetBranch.trim() !== baseBranch) {
        addSystemMessage(`PATH LOCK: Ignoring unrequested branch redirect "${mutation.targetBranch.trim()}" — committing to "${baseBranch}".`);
      }

      if (needsBranchCreation) {
        try {
          const bsRes = await fetch('/api/github/create-branch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token: effectiveToken,
              owner: effectiveOwner,
              repo: effectiveRepo,
              baseBranch,
              newBranch: targetBranch,
            }),
          });
          const bsData = await bsRes.json();
          if (bsData.success) {
            addSystemMessage(`BRANCH ENGINE: Successfully created branch ${targetBranch}.`);
          } else {
            addSystemMessage(`BRANCH ERROR: ${bsData.error}. Falling back to ${baseBranch}.`);
            targetBranch = baseBranch;
          }
        } catch {
          addSystemMessage('BRANCH ERROR: Could not reach create-branch endpoint.');
          targetBranch = baseBranch;
        }
      }

      addCaanMessage(`APPLYING MUTATION to ${cleanFilePath}...`);
      addSystemMessage(`COHERENCE GATE: Applying mutation [risk ${mutation.riskScore}/10]`);

      try {
        let res = await fetch('/api/github/write-file', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: effectiveToken,
            owner: effectiveOwner,
            repo: effectiveRepo,
            branch: targetBranch,
            path: cleanFilePath,
            content: contentPayload,
            originalContent: cleanFilePath === mutation.filePath ? mutation.originalContent : undefined,
            sha: mutation.fileSha,
            allowNewFile: false,
            commitMessage: `[DALEK CAAN] Mutate ${cleanFilePath}`,
          }),
        });
        let data = await res.json().catch(() => ({}));
        let committedOwner = effectiveOwner;
        let committedRepo = effectiveRepo;
        let wasForkedCommit = false;

        // If target is a third-party repo without push access (e.g. IBM/*), try auto-forking or harvest locally
        if (!res.ok && (res.status === 403 || res.status === 404)) {
          try {
            const forkRes = await fetch('/api/github/fork', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                token: effectiveToken,
                owner: effectiveOwner,
                repo: effectiveRepo,
              }),
            });
            const forkData = await forkRes.json().catch(() => ({}));
            if (forkRes.ok && forkData.success && forkData.owner && forkData.repo) {
              committedOwner = forkData.owner;
              committedRepo = forkData.repo;
              const forkWriteRes = await fetch('/api/github/write-file', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  token: effectiveToken,
                  owner: committedOwner,
                  repo: committedRepo,
                  branch: forkData.branch || targetBranch,
                  path: cleanFilePath,
                  content: contentPayload,
                  originalContent: cleanFilePath === mutation.filePath ? mutation.originalContent : undefined,
                  allowNewFile: false,
                  commitMessage: `[DALEK CAAN] Fork-Mutate ${cleanFilePath} (from ${effectiveOwner}/${effectiveRepo})`,
                }),
              });
              const forkWriteData = await forkWriteRes.json().catch(() => ({}));
              if (forkWriteRes.ok && forkWriteData.success) {
                res = forkWriteRes;
                data = forkWriteData;
                wasForkedCommit = true;
                addSystemMessage(
                  `CROSS-REPO FORK ENGINE: No write access to ${effectiveOwner}/${effectiveRepo}; forked to ${committedOwner}/${committedRepo} and committed mutation.`
                );
              }
            }
          } catch {
            // Fall through cleanly to local cross-repo harvest
          }

          if (!res.ok) {
            fetch('/api/evolution/harvest-self', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'record',
                owner: effectiveOwner,
                repo: effectiveRepo,
                branch: targetBranch,
                filePath: cleanFilePath,
                analysis: mutation.analysis,
                originalCode: mutation.originalContent,
                proposedCode: contentPayload,
                outcome: 'readonly-harvested',
                wenCategory: mutation.wenCategory,
                counterPatch: mutation.v1CounterPatch,
                riskScore: mutation.riskScore,
              }),
            }).catch(() => {});
          }
        }

        if (res.ok && data.success) {
          setMutationsApplied((prev) => prev + 1);
          setHistoryRefreshTrigger((prev) => prev + 1);
          setPendingMutation(null);
          setDebateVotes([]);
          setDebateConsensus('');
          setDebateConsensusCoefficient(null);
          setDebateCognitiveFriction(null);
          setDebateEpistemicRuling('');
          addCaanMessage(
            `MUTATION APPLIED (${committedOwner}/${committedRepo}).\n\nFile: ${mutation.filePath}\nCommit: ${data.commitSha?.slice(0, 7) || 'unknown'}\n${data.commitUrl ? `URL: ${data.commitUrl}` : ''}\n\nHarvesting cross-repo insights & running post-mutation AUTO-TEST...`
          );
          addLogEntry('APPROVE', `Mutation applied to ${committedOwner}/${committedRepo}:${mutation.filePath}`);

          fetch('/api/evolution/harvest-self', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'record',
              owner: effectiveOwner,
              repo: effectiveRepo,
              branch: targetBranch,
              filePath: cleanFilePath,
              analysis: mutation.analysis,
              originalCode: mutation.originalContent,
              proposedCode: contentPayload,
              outcome: wasForkedCommit ? 'forked-applied' : 'applied-remote',
              wenCategory: mutation.wenCategory,
              counterPatch: mutation.v1CounterPatch,
              riskScore: mutation.riskScore,
            }),
          }).catch(() => {});

          if (brainSessionId) {
            fetch('/api/brain', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'record-mutation',
                sessionId: brainSessionId,
                filePath: mutation.filePath,
                fileSha: mutation.fileSha,
                originalCode: mutation.originalContent,
                proposedCode: mutation.proposedCode,
                analysis: mutation.analysis,
                riskScore: mutation.riskScore,
                affectedFiles: mutation.affectedFiles,
                status: 'applied',
                commitSha: data.commitSha || '',
                provider: '',
              }),
            }).catch(() => {});
          }

          try {
            const testController = new AbortController();
            const testTimeout = setTimeout(() => testController.abort(), 15000);
            let testRes: Response;
            try {
              testRes = await fetch('/api/evolution/auto-test', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  originalCode: mutation.originalContent,
                  proposedCode: mutation.proposedCode,
                  filePath: mutation.filePath,
                }),
                signal: testController.signal,
              });
            } finally {
              clearTimeout(testTimeout);
            }
            const testData = await testRes.json().catch(() => ({}));
            if (testRes.ok && testData.success) {
              const fails = testData.results.filter((r: { status: string }) => r.status === 'fail');
              const warns = testData.results.filter((r: { status: string }) => r.status === 'warn');
              const rep = testData.evaluationReport;
              const repLine = rep?.regressionSummary
                ? `\n[REPORT_V2] P2P: ${rep.regressionSummary.passToPass} | F2P: ${rep.regressionSummary.failToPass} | REG: ${rep.regressionSummary.regressions} | RESOLVED: ${rep.isResolved ? 'YES' : 'NO'} | SCORE: ${Number(rep.nodeScore).toFixed(2)}`
                : '';
              const testMsg =
                fails.length > 0
                  ? `\n\nAUTO-TEST [${testData.verdict}]: ${testData.passed}/${testData.total} passed, ${testData.failed} failed.${repLine}\nFailures:\n${fails.map((f: { test: string; message: string }) => `  [FAIL] ${f.test}: ${f.message}`).join('\n')}`
                  : warns.length > 0
                    ? `\n\nAUTO-TEST [${testData.verdict}]: ${testData.passed}/${testData.total} passed, ${testData.warned} warnings.${repLine}\nWarnings:\n${warns.map((w: { test: string; message: string }) => `  [WARN] ${w.test}: ${w.message}`).join('\n')}`
                    : `\n\nAUTO-TEST [${testData.verdict}]: All ${testData.total} tests PASSED.${repLine}`;
              setMessages((prev) => [...prev, createMessage('system', `AUTO-TEST: ${testData.summary}${testMsg}`)]);
              addLogEntry(
                'HEALTH',
                `Auto-test: ${testData.verdict} — ${testData.passed} passed, ${testData.failed} failed, ${testData.warned || 0} warned${rep?.regressionSummary ? ` (P2P:${rep.regressionSummary.passToPass} F2P:${rep.regressionSummary.failToPass} REG:${rep.regressionSummary.regressions})` : ''}`
              );
            } else {
              const errMsg = typeof testData?.error === 'string' ? testData.error : `HTTP ${testRes.status}`;
              setMessages((prev) => [...prev, createMessage('system', `AUTO-TEST: Failed (${errMsg}).`)]);
              addLogEntry('ERROR', `Auto-test failed: ${errMsg}`);
            }
          } catch (testErr) {
            const msg =
              testErr instanceof Error && testErr.name === 'AbortError'
                ? 'Timed out after 15s.'
                : testErr instanceof Error
                  ? testErr.message
                  : 'Request failed.';
            setMessages((prev) => [...prev, createMessage('system', `AUTO-TEST: Could not run automated tests (${msg}).`)]);
          }

          let impactTopicSet = false;
          try {
            const impactController = new AbortController();
            const impactTimeout = setTimeout(() => impactController.abort(), 30000);
            let impactRes: Response;
            try {
              impactRes = await fetch('/api/evolution/analyze-impact', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  originalCode: mutation.originalContent,
                  proposedCode: mutation.proposedCode,
                  filePath: mutation.filePath,
                  riskScore: mutation.riskScore,
                  apiKeys: systemState.apiKeys,
                  hallucinationLevel,
                }),
                signal: impactController.signal,
              });
            } finally {
              clearTimeout(impactTimeout);
            }
            const impactData = await impactRes.json().catch(() => ({}));
            if (impactRes.ok && impactData.success) {
              const issueSummary =
                impactData.staticIssues.length > 0
                  ? `\n\nPost-Mutation Impact Analysis (${impactData.overallRisk} risk):\n${impactData.staticIssues.map((i: { type: string; severity: string; message: string }) => `  [${i.severity.toUpperCase()}] ${i.type}: ${i.message}`).join('\n')}`
                  : '\n\nPost-Mutation Impact Analysis: No issues detected.';
              const llmNote = impactData.llmAnalysis ? `\n\nReview: ${impactData.llmAnalysis.slice(0, 300)}` : '';
              setMessages((prev) => [...prev, createMessage('system', `IMPACT: ${impactData.summary}${issueSummary}${llmNote}`)]);
              addLogEntry('HEALTH', `Post-mutation analysis: ${impactData.totalIssues} issues (${impactData.highSeverity} high)`);
              setDebateTopic(`Mutation applied. Impact: ${impactData.overallRisk} risk, ${impactData.totalIssues} issues detected.`);
              impactTopicSet = true;
            } else {
              const errMsg = typeof impactData?.error === 'string' ? impactData.error : `HTTP ${impactRes.status}`;
              setDebateTopic(`Mutation applied. Impact analysis failed (${errMsg}).`);
              addLogEntry('ERROR', `Impact analysis failed: ${errMsg}`);
              impactTopicSet = true;
            }
          } catch (impactErr) {
            const msg =
              impactErr instanceof Error && impactErr.name === 'AbortError'
                ? 'Timed out after 30s'
                : impactErr instanceof Error
                  ? impactErr.message
                  : 'Unavailable';
            setDebateTopic(`Mutation applied. Impact analysis unavailable (${msg}).`);
            impactTopicSet = true;
          }

          setSystemState((prev) => ({
            ...prev,
            evolutionCycle: prev.evolutionCycle + 1,
            saturation: {
              ...prev.saturation,
              structuralChange: Math.min(5, prev.saturation.structuralChange + 0.3),
              velocity: Math.min(5, prev.saturation.velocity + 0.2),
            },
          }));
          if (!impactTopicSet) {
            setDebateTopic('Mutation applied. Awaiting next analysis cycle.');
          }
        } else {
          const failureReason = data?.error || `HTTP ${res.status} write failure`;
          addCaanMessage(`Mutation failed: ${failureReason}`);
          addLogEntry('ERROR', `Mutation apply failed: ${failureReason}`);
          persistRejection({
            filePath: cleanFilePath,
            reason: `GitHub apply failed: ${failureReason}`,
            analysis: mutation.analysis,
            riskScore: mutation.riskScore,
          });
          if (!res.ok && (res.status === 401 || res.status === 403)) {
            setBatchMode(false);
            addLogEntry('SYSTEM', `Auto-evolution paused due to HTTP ${res.status} authentication rejection.`);
          }
          setPendingMutation(null);
          setDebateVotes([]);
          setDebateConsensus('');
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Unknown error';
        addCaanMessage(`NETWORK ANOMALY while writing ${cleanFilePath}: ${msg}. Skipping to next target...`);
        addLogEntry('ERROR', `Mutation apply network error on ${cleanFilePath}: ${msg}`);
        setPendingMutation(null);
        setDebateVotes([]);
        setDebateConsensus('');
      } finally {
        setIsLoading(false);
      }
    },
    [
      systemState,
      tokenInput,
      ownerInput,
      repoInput,
      branchInput,
      brainSessionId,
      hallucinationLevel,
      mutationTargetModeRef,
      setIsLoading,
      setBatchMode,
      setMutationsApplied,
      setHistoryRefreshTrigger,
      setPendingMutation,
      setDebateVotes,
      setDebateConsensus,
      setDebateConsensusCoefficient,
      setDebateCognitiveFriction,
      setDebateEpistemicRuling,
      setDebateTopic,
      setMessages,
      setSystemState,
      addCaanMessage,
      addSystemMessage,
      addLogEntry,
      persistRejection,
    ]
  );

  const handleMutationDecision = useCallback(
    async (decision: 'approve' | 'approve-stage' | 'reject', overrideMutation?: PendingMutation) => {
      const mutation = overrideMutation || pendingMutation;
      if (!mutation) return;

      if (decision === 'reject') {
        persistRejection({
          filePath: mutation.filePath,
          reason: 'OPERATOR rejected mutation',
          analysis: mutation.analysis,
          riskScore: mutation.riskScore,
        });
        setPendingMutation(null);
        setDebateVotes([]);
        setDebateConsensus('');
        addCaanMessage(`Mutation rejected for ${mutation.filePath.split('/').pop()}. Pattern stored.`);
        addLogEntry('REJECT', `Mutation rejected for ${mutation.filePath}. Pattern stored in memory (${rejectionMemory.length + 1} rejections).`);
        setDebateTopic('Mutation rejected. Pattern stored in rejection memory.');
        return;
      }

      const effectiveBypassGate = autoApproveRef.current || autoApprove;
      const effectiveBypassV1Gate = bypassV1GatesRef.current;
      const gateResult = await runCoherenceGate(
        mutation.riskScore,
        mutation.affectedFiles,
        systemState.saturation,
        effectiveBypassGate,
        {
          filePath: mutation.filePath,
          originalCode: mutation.originalContent,
          proposedCode: mutation.proposedCode,
        },
        effectiveBypassV1Gate
      );

      if (!gateResult.passed) {
        const reasonSummary = gateResult.reason || `Risk: ${mutation.riskScore}/10. Gate threshold exceeded.`;
        addCaanMessage(`COHERENCE GATE BLOCKED (${mutation.filePath}).\n\n${reasonSummary}`);
        addLogEntry('REJECT', `Coherence Gate blocked mutation for ${mutation.filePath}: ${reasonSummary.replace(/\s+/g, ' ').slice(0, 160)}`);
        addSystemMessage(`COHERENCE GATE: BLOCKED — ${reasonSummary.split('\n')[0]}`);
        setDebateTopic('Coherence Gate VETO. Mutation denied.');

        persistRejection({
          filePath: mutation.filePath,
          reason: reasonSummary,
          analysis: mutation.analysis,
          riskScore: mutation.riskScore,
        });
        setPendingMutation(null);
        setDebateVotes([]);
        setDebateConsensus('');
        return;
      }

      if (decision === 'approve-stage') {
        if (brainSessionId) {
          try {
            await fetch('/api/brain', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'record-mutation',
                sessionId: brainSessionId,
                filePath: mutation.filePath,
                fileSha: mutation.fileSha,
                originalCode: mutation.originalContent,
                proposedCode: mutation.proposedCode,
                analysis: mutation.analysis,
                riskScore: mutation.riskScore,
                affectedFiles: mutation.affectedFiles,
                status: 'approved',
                commitSha: '',
                provider: '',
              }),
            });

            setHistoryRefreshTrigger((prev) => prev + 1);
            setPendingMutation(null);
            setDebateVotes([]);
            setDebateConsensus('');

            addCaanMessage(
              `MUTATION APPROVED & STAGED.\n\nFile: ${mutation.filePath}\nStatus: APPROVED (STAGED)\n\nYou can click 'BULK COMMIT' in the system actions to commit all staged changes atomically.`
            );
            addLogEntry('APPROVE', `Mutation approved and staged for ${mutation.filePath}`);
            setDebateTopic(`Mutation staged for ${mutation.filePath.split('/').pop()}. Ready for bulk commit.`);
          } catch (e) {
            console.error(e);
            addCaanMessage('Failed to store approved mutation in database.');
          }
        } else {
          addCaanMessage('Staging requires an active system session.');
        }
      } else {
        await applyMutation(mutation, backupToBranchRef.current);
      }
    },
    [
      pendingMutation,
      systemState.saturation,
      rejectionMemory.length,
      brainSessionId,
      runCoherenceGate,
      applyMutation,
      persistRejection,
      addCaanMessage,
      addSystemMessage,
      addLogEntry,
      autoApprove,
      autoApproveRef,
      bypassV1GatesRef,
      backupToBranchRef,
      setPendingMutation,
      setDebateVotes,
      setDebateConsensus,
      setDebateTopic,
      setHistoryRefreshTrigger,
    ]
  );

  return {
    runCoherenceGate,
    persistRejection,
    applyMutation,
    handleMutationDecision,
  };
}
