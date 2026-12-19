'use client';

import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { SETUP_STEPS } from '@/lib/constants';
import { BINARY_EXTENSIONS, parseOwnerRepoInput } from '@/lib/page-utils';
import type { UserRepoSummary } from '@/components/SetupPortal';
import type { BranchInfo, EvolutionLogEntry, GitHubFile, SystemState } from '@/lib/types';

interface UseSetupHandlersParams {
  systemState: SystemState;
  setSystemState: Dispatch<SetStateAction<SystemState>>;
  tokenInput: string;
  ownerInput: string;
  setOwnerInput: (val: string) => void;
  repoInput: string;
  branchInput: string;
  setSetupError: (val: string | null) => void;
  setSetupTesting: (val: boolean) => void;
  setCreatingNewRepo: (val: boolean) => void;
  setReposLoading: (val: boolean) => void;
  allUserRepositories: UserRepoSummary[];
  setAllUserRepositories: Dispatch<SetStateAction<UserRepoSummary[]>>;
  setBranches: Dispatch<SetStateAction<BranchInfo[]>>;
  setBranchesLoading: (val: boolean) => void;
  scannedFiles: GitHubFile[];
  setScannedFiles: Dispatch<SetStateAction<GitHubFile[]>>;
  setSelectedFileIndex: (idx: number) => void;
  setBatchQueue: Dispatch<SetStateAction<GitHubFile[]>>;
  setBatchProgress: Dispatch<SetStateAction<number>>;
  setBatchMode: (val: boolean) => void;
  setAutoApprove: (val: boolean) => void;
  setAutoDebate: (val: boolean) => void;
  autoApproveRef: MutableRefObject<boolean>;
  autoDebateRef: MutableRefObject<boolean>;
  setCycleAmount: (val: number) => void;
  setLazyAssPendingStart: (val: boolean) => void;
  setIsLoading: (val: boolean) => void;
  setDeployStatus: Dispatch<SetStateAction<'idle' | 'deploying' | 'success' | 'error'>>;
  createFileModal: { isOpen: boolean; path: string; content: string };
  setCreateFileModal: Dispatch<SetStateAction<{ isOpen: boolean; path: string; content: string }>>;
  deployRepoModal: { isOpen: boolean; repoName: string };
  setDeployRepoModal: Dispatch<SetStateAction<{ isOpen: boolean; repoName: string }>>;
  quickActionRef: MutableRefObject<((action: string, overrideFileIndex?: number) => Promise<void>) | undefined>;
  addCaanMessage: (content: string) => void;
  addSystemMessage: (content: string) => void;
  addLogEntry: (type: EvolutionLogEntry['type'], description: string) => void;
}

export function useSetupHandlers(params: UseSetupHandlersParams) {
  const {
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
  } = params;

  const fetchReposWithToken = useCallback(
    async (customToken?: string) => {
      const tokenToUse = customToken || tokenInput.trim() || systemState.apiKeys.github.trim();
      const hasServerToken = systemState.connectionStatus.github === 'connected';
      if (!tokenToUse && !hasServerToken) {
        setSetupError('A VALUED GITHUB TOKEN IS REQUIRED TO SYNC THE REPOS.');
        return;
      }
      setReposLoading(true);
      setSetupError(null);
      try {
        const res = await fetch('/api/github/user-repos', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: tokenToUse }),
        });
        const data = await res.json();
        if (data.success && Array.isArray(data.repos)) {
          setAllUserRepositories(data.repos);
          const userCount = data.repos.filter((r: { isGlobalSiphon?: boolean }) => !r.isGlobalSiphon).length;
          const globalCount = data.repos.filter((r: { isGlobalSiphon?: boolean }) => r.isGlobalSiphon).length;
          addLogEntry('CONNECT', `Synced ${userCount} user portfolios and ${globalCount} global elite architectures from GitHub.`);
          if (data.repos.length > 0 && !ownerInput.trim()) {
            setOwnerInput(data.repos[0].owner || '');
          }
        } else {
          setSetupError(data.error || 'Failed to load active portfolios from GitHub.');
        }
      } catch {
        setSetupError('Network exception while syncing active portfolios.');
      } finally {
        setReposLoading(false);
      }
    },
    [tokenInput, systemState.apiKeys.github, systemState.connectionStatus.github, ownerInput, setSetupError, setReposLoading, setAllUserRepositories, setOwnerInput, addLogEntry]
  );

  const loadUserRepos = useCallback(async () => {
    const hasGithub = Boolean(systemState.apiKeys.github || systemState.connectionStatus.github === 'connected');
    if (!hasGithub) return;
    setReposLoading(true);
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await fetch('/api/github/user-repos', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: systemState.apiKeys.github }),
        });
        let data: { success?: boolean; repos?: unknown[]; error?: string } | null = null;
        try {
          data = await res.json();
        } catch {
          data = null;
        }
        if (data?.success && Array.isArray(data.repos)) {
          setAllUserRepositories(data.repos as Parameters<typeof setAllUserRepositories>[0]);
          return;
        }
        const isTransient = !data || res.status === 502 || res.status === 503 || res.status === 504;
        if (isTransient && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
          continue;
        }
        if (data?.error) {
          console.warn('Failed to load repos:', data.error);
        }
        return;
      }
    } catch (e) {
      console.warn('Failed to load repos:', e instanceof Error ? e.message : String(e));
    } finally {
      setReposLoading(false);
    }
  }, [systemState.apiKeys.github, systemState.connectionStatus.github, setReposLoading, setAllUserRepositories]);

  const handleCreateNewRepoAndBackup = useCallback(async () => {
    const token = tokenInput.trim() || systemState.apiKeys.github.trim();
    const hasServerToken = systemState.connectionStatus.github === 'connected';
    const repoName = repoInput.trim();
    const branch = branchInput.trim() || 'main';
    if ((!token && !hasServerToken) || !repoName) {
      setSetupError('GITHUB TOKEN AND A NEW REPOSITORY NAME ARE REQUIRED TO INITIATE BACKUP.');
      return;
    }

    setCreatingNewRepo(true);
    setSetupError(null);
    addLogEntry('SYSTEM', `Initiating fresh backup to repository: ${repoName}...`);

    try {
      const res = await fetch('/api/github/create-repo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          repoName,
          description: 'DARLEK CANN v3.1 — Code Evolution Engine',
        }),
      });
      const data = await res.json();

      if (data.success) {
        addLogEntry('APPROVE', `Database evolved! New repository created and backed up successfully: ${data.fullName}`);

        const owner = data.fullName ? data.fullName.split('/')[0] : ownerInput.trim();
        setOwnerInput(owner);

        if (token) {
          await fetch('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'save', secrets: { github: token } }),
          }).catch(() => {});
        }

        setSystemState((prev) => ({
          ...prev,
          apiKeys: { ...prev.apiKeys, github: token || prev.apiKeys.github },
          repoConfig: { owner, repo: repoName, branch },
          connectionStatus: { ...prev.connectionStatus, github: 'connected' },
          setupComplete: true,
        }));

        autoApproveRef.current = true;
        autoDebateRef.current = true;
        setAutoApprove(true);
        setAutoDebate(true);
        setIsLoading(true);
        addCaanMessage(`Evolved repository setup completed! Initializing total evolutionary scan on ${owner}/${repoName}...`);

        const scanRes = await fetch('/api/github/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, owner, repo: repoName, branch }),
        });
        const scanData = await scanRes.json();
        if (scanData.files) {
          setScannedFiles(scanData.files);
          setSelectedFileIndex(-1);
          setSystemState((prev) => ({
            ...prev,
            evolutionCycle: prev.evolutionCycle + 1,
            setupComplete: true,
          }));
          addLogEntry('SCAN', `Scanned ${owner}/${repoName} successfully — ${scanData.total} files.`);

          const codeFiles = scanData.files.filter((f: GitHubFile) => {
            const lowerPath = f.path.toLowerCase();
            return !BINARY_EXTENSIONS.some((ext) => lowerPath.endsWith(ext));
          });

          if (codeFiles.length > 0) {
            setBatchQueue(codeFiles);
            setBatchProgress(0);
            setBatchMode(true);
            addCaanMessage(
              `AUTONOMOUS CYCLIC UPGRADE INITIATED ON NEW REPOSITORY.\n\nEvolving ${codeFiles.length} files end-to-end.\nAuto-approve is ENGAGED.\nDirect injection is ONLINE.`
            );
          } else {
            addCaanMessage('No modifiable text or source files found in the repository.');
          }
        } else {
          setSetupError(`New repository created, but evolutionary scan failed: ${scanData.error || 'Check repository branch'}`);
          setSystemState((prev) => ({ ...prev, setupComplete: false }));
        }
      } else {
        setSetupError(data.error || 'GitHub declined repository creation. Check name uniqueness / token permissions.');
      }
    } catch {
      setSetupError('Network exception occurred during repository consolidation.');
      addLogEntry('ERROR', 'Repository consolidation broke down.');
    } finally {
      setCreatingNewRepo(false);
      setIsLoading(false);
    }
  }, [
    tokenInput,
    systemState.apiKeys.github,
    systemState.connectionStatus.github,
    repoInput,
    branchInput,
    ownerInput,
    setCreatingNewRepo,
    setSetupError,
    setOwnerInput,
    setSystemState,
    autoApproveRef,
    autoDebateRef,
    setAutoApprove,
    setAutoDebate,
    setIsLoading,
    setScannedFiles,
    setSelectedFileIndex,
    setBatchQueue,
    setBatchProgress,
    setBatchMode,
    addCaanMessage,
    addLogEntry,
  ]);

  const handleEngageLazyAssCycle = useCallback(() => {
    autoApproveRef.current = true;
    autoDebateRef.current = true;
    setAutoApprove(true);
    setAutoDebate(true);
    setCycleAmount(5);
    if (scannedFiles.length === 0) {
      addCaanMessage(
        '🚀 LAZY ASS CYCLE ACTIVATED: Repository scan initiated. Once complete, full automatic 5-cycle evolution siphoning from your entire portfolio and pruning dead-weight/redundancies will start!'
      );
      addLogEntry('SYSTEM', 'Lazy Ass Mode: Initiating repository scan (Siphon & Prune enabled)');
      setLazyAssPendingStart(true);
      quickActionRef.current?.('scan');
    } else {
      addCaanMessage(
        `🚀 LAZY ASS CYCLE ACTIVATED: Starting automatic evolution siphoning design frameworks from ${allUserRepositories.filter((r) => !r.isGlobalSiphon).length} companion and ${allUserRepositories.filter((r) => r.isGlobalSiphon).length} global repositories! All mutations will prune redundancies into working code and retain enhancements.`
      );
      addLogEntry('SYSTEM', 'Lazy Ass Mode: Starting evolution loop immediately (Siphon & Prune enabled)');
      quickActionRef.current?.('propose-all');
    }
  }, [
    autoApproveRef,
    autoDebateRef,
    setAutoApprove,
    setAutoDebate,
    setCycleAmount,
    scannedFiles.length,
    allUserRepositories,
    setLazyAssPendingStart,
    quickActionRef,
    addCaanMessage,
    addLogEntry,
  ]);

  const handleTestConnection = useCallback(
    async (provider: string, key: string) => {
      setSystemState((prev) => ({
        ...prev,
        connectionStatus: { ...prev.connectionStatus, [provider]: 'testing' as const },
      }));

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        let res: Response;
        try {
          const payload: Record<string, string> = { provider, key };
          if (provider === 'nvidia' && systemState.apiKeys.nvidiaModel) {
            payload.model = systemState.apiKeys.nvidiaModel;
          }
          res = await fetch('/api/setup/test-connection', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeout);
        }
        const data = await res.json();

        if (data.success) {
          if (key.trim() || (provider === 'nvidia' && systemState.apiKeys.nvidiaModel)) {
            const secretsPayload: Record<string, string> = {};
            if (key.trim()) secretsPayload[provider] = key.trim();
            if (provider === 'nvidia' && systemState.apiKeys.nvidiaModel) {
              secretsPayload.nvidiaModel = systemState.apiKeys.nvidiaModel;
            }
            await fetch('/api/vault', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'save', secrets: secretsPayload }),
            }).catch(() => {});
          }
          setSystemState((prev) => ({
            ...prev,
            connectionStatus: { ...prev.connectionStatus, [provider]: 'connected' as const },
            apiKeys: { ...prev.apiKeys, [provider]: key },
            geminiGeoblocked: false,
          }));
          const label = provider.toUpperCase();
          addLogEntry('CONNECT', `${label} online — ${data.message}`);
          addCaanMessage(provider === 'github' ? 'GitHub connected.' : `${label} connected.`);
        } else if (data.geoblocked) {
          setSystemState((prev) => ({
            ...prev,
            connectionStatus: { ...prev.connectionStatus, [provider]: 'error' as const },
            geminiGeoblocked: true,
          }));
          addLogEntry('SYSTEM', 'GEMINI geoblocked in this region — Dalek Brain engine active.');
          addCaanMessage('Gemini blocked in this region. Dalek Brain engine active.');
        } else {
          setSystemState((prev) => ({
            ...prev,
            connectionStatus: { ...prev.connectionStatus, [provider]: 'error' as const },
          }));
          const label = provider.toUpperCase();
          const detailMsg = typeof data.message === 'string' && data.message.trim() ? data.message : `${label} connection failed.`;
          addLogEntry('ERROR', detailMsg);
          addCaanMessage(detailMsg);
        }
      } catch {
        setSystemState((prev) => ({
          ...prev,
          connectionStatus: { ...prev.connectionStatus, [provider]: 'error' as const },
        }));
        const label = provider.toUpperCase();
        addLogEntry('ERROR', `${label} — network error.`);
        addCaanMessage('Network error. Try again.');
      }
    },
    [setSystemState, addCaanMessage, addLogEntry, systemState.apiKeys.nvidiaModel]
  );

  const handleAutoStart = useCallback(async () => {
    const effectiveToken = tokenInput.trim() || systemState.apiKeys.github.trim();
    const parsedCombo = parseOwnerRepoInput(repoInput) || parseOwnerRepoInput(ownerInput);
    const resolvedOwner = (parsedCombo ? parsedCombo.owner : ownerInput).trim();
    const resolvedRepo = (parsedCombo ? parsedCombo.repo : repoInput).trim();
    const resolvedBranch = branchInput.trim() || 'main';

    const missing: string[] = [];
    if (!resolvedOwner) missing.push('Organization / Profile (or owner/repo)');
    if (!resolvedRepo) missing.push('Repository Name');
    if (missing.length > 0) {
      setSetupError(`Missing required field(s): ${missing.join(', ')}.`);
      return;
    }
    setSetupTesting(true);
    setSetupError(null);
    addLogEntry('CONNECT', 'Verifying GitHub access key...');

    try {
      const res = await fetch('/api/setup/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'github', key: effectiveToken }),
      });
      const data = await res.json();
      if (data.success) {
        addLogEntry('CONNECT', `GitHub link established with ${resolvedOwner}/${resolvedRepo}`);
        addLogEntry('CONNECT', 'Retrieving user portfolio & design context...');
        try {
          const reposRes = await fetch('/api/github/user-repos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: effectiveToken }),
          });
          const reposData = await reposRes.json();
          if (reposData.success && Array.isArray(reposData.repos)) {
            setAllUserRepositories(reposData.repos);
            const userCount = reposData.repos.filter((r: { isGlobalSiphon?: boolean }) => !r.isGlobalSiphon).length;
            const globalCount = reposData.repos.filter((r: { isGlobalSiphon?: boolean }) => r.isGlobalSiphon).length;
            addLogEntry('CONNECT', `Successfully loaded ${userCount} user and ${globalCount} global designs in portfolio context.`);
          }
        } catch (e) {
          console.error('Failed to load portfolio repos synchronously:', e);
        }

        if (effectiveToken) {
          await fetch('/api/vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'save', secrets: { github: effectiveToken } }),
          }).catch(() => {});
        }

        setSystemState((prev) => ({
          ...prev,
          apiKeys: { ...prev.apiKeys, github: effectiveToken || prev.apiKeys.github },
          repoConfig: { owner: resolvedOwner, repo: resolvedRepo, branch: resolvedBranch },
          connectionStatus: { ...prev.connectionStatus, github: 'connected' },
          setupComplete: true,
        }));

        autoApproveRef.current = true;
        autoDebateRef.current = true;
        setAutoApprove(true);
        setAutoDebate(true);
        setIsLoading(true);
        addCaanMessage('Initiating total repo evolutionary upgrade. Scanning target code modules...');

        const scanRes = await fetch('/api/github/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token: effectiveToken,
            owner: resolvedOwner,
            repo: resolvedRepo,
            branch: resolvedBranch,
          }),
        });
        const scanData = await scanRes.json();
        if (scanData.files) {
          const activeBranch =
            typeof scanData.resolvedBranch === 'string' && scanData.resolvedBranch.trim()
              ? scanData.resolvedBranch.trim()
              : resolvedBranch;
          setScannedFiles(scanData.files);
          setSelectedFileIndex(-1);
          setSystemState((prev) => ({
            ...prev,
            evolutionCycle: prev.evolutionCycle + 1,
            repoConfig: { ...prev.repoConfig, branch: activeBranch },
            setupComplete: true,
          }));
          addLogEntry('SCAN', `Scanned ${resolvedOwner}/${resolvedRepo}@${activeBranch} — ${scanData.total} files.`);

          const codeFiles = scanData.files.filter((f: GitHubFile) => {
            const lowerPath = f.path.toLowerCase();
            return !BINARY_EXTENSIONS.some((ext) => lowerPath.endsWith(ext));
          });

          if (codeFiles.length > 0) {
            setBatchQueue(codeFiles);
            setBatchProgress(0);
            setBatchMode(true);
            addCaanMessage(
              `AUTONOMOUS CYCLIC UPGRADE INITIATED.\n\nEvolving ${codeFiles.length} files end-to-end.\nAuto-approve is ENGAGED.\nDirect injection is ONLINE.`
            );
          } else {
            addCaanMessage('No modifiable text or source files found in the repository.');
          }
        } else {
          setSetupError(`GitHub authenticated, but directory search failed: ${scanData.error || 'Check repository coordinates'}`);
          setSystemState((prev) => ({ ...prev, setupComplete: false }));
        }
      } else {
        setSetupError(data.message || 'GITHUB VERIFICATION DENIED. Check your Personal Access Token.');
        addLogEntry('ERROR', 'GitHub verification denied.');
      }
    } catch {
      setSetupError('NETWORK EXCEPTION. Access key portal unresponsive.');
      addLogEntry('ERROR', 'Access key verification timed out.');
    } finally {
      setSetupTesting(false);
      setIsLoading(false);
    }
  }, [
    tokenInput,
    systemState.apiKeys.github,
    ownerInput,
    repoInput,
    branchInput,
    setSetupTesting,
    setSetupError,
    setAllUserRepositories,
    setSystemState,
    autoApproveRef,
    autoDebateRef,
    setAutoApprove,
    setAutoDebate,
    setIsLoading,
    setScannedFiles,
    setSelectedFileIndex,
    setBatchQueue,
    setBatchProgress,
    setBatchMode,
    addLogEntry,
    addCaanMessage,
  ]);

  const handleUpdateKey = useCallback(
    (key: string, value: string) => {
      setSystemState((prev) => ({
        ...prev,
        apiKeys: { ...prev.apiKeys, [key]: value },
      }));
    },
    [setSystemState]
  );

  const handleUpdateRepoConfig = useCallback(
    (field: 'owner' | 'repo' | 'branch', value: string) => {
      setSystemState((prev) => ({
        ...prev,
        repoConfig: { ...prev.repoConfig, [field]: value },
      }));
    },
    [setSystemState]
  );

  const advanceSetup = useCallback(
    (newStep: number) => {
      if (newStep >= SETUP_STEPS.length) {
        setSystemState((prev) => ({ ...prev, setupComplete: true }));
        setTimeout(() => addCaanMessage('Systems operational. Ready to evolve.'), 300);
        addLogEntry('SYSTEM', 'Systems operational.');
        return;
      }

      const nextStep = SETUP_STEPS[newStep];
      setSystemState((prev) => ({ ...prev, currentStep: newStep }));

      setTimeout(() => {
        if (nextStep.required) {
          addCaanMessage(nextStep.description);
        } else {
          addCaanMessage(nextStep.description + ' (optional — type "skip" to continue).');
        }
      }, 300);
    },
    [setSystemState, addCaanMessage, addLogEntry]
  );

  const fetchBranches = useCallback(async () => {
    const { apiKeys, repoConfig, connectionStatus } = systemState;
    const hasGithub = Boolean(apiKeys.github || connectionStatus.github === 'connected');
    if (!hasGithub || !repoConfig.owner || !repoConfig.repo) return;

    setBranchesLoading(true);
    try {
      const res = await fetch('/api/github/branches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: apiKeys.github,
          owner: repoConfig.owner,
          repo: repoConfig.repo,
        }),
      });
      const data = await res.json();
      if (data.branches) {
        setBranches(data.branches);
      }
    } catch {
      // Non-critical
    } finally {
      setBranchesLoading(false);
    }
  }, [systemState, setBranches, setBranchesLoading]);

  const handleCreateFileSubmit = useCallback(async () => {
    const trimmedPath = createFileModal.path.trim();
    const hasGithubAuth = Boolean(systemState.apiKeys.github || systemState.connectionStatus.github === 'connected');
    if (!trimmedPath || !hasGithubAuth || !systemState.repoConfig.owner || !systemState.repoConfig.repo) {
      addCaanMessage('GitHub token, repository configuration, and file path are required.');
      return;
    }
    setIsLoading(true);
    addCaanMessage(`Creating new file: ${trimmedPath}...`);

    try {
      const res = await fetch('/api/github/write-file', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: systemState.apiKeys.github,
          owner: systemState.repoConfig.owner,
          repo: systemState.repoConfig.repo,
          branch: systemState.repoConfig.branch,
          path: trimmedPath,
          content: createFileModal.content,
          sha: undefined,
          allowNewFile: true,
          commitMessage: `[DALEK CAAN] Create new file: ${trimmedPath}`,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        addCaanMessage(`Successfully created ${trimmedPath}.`);
        addLogEntry('SYSTEM', `Created new file: ${trimmedPath}`);
        setCreateFileModal({ isOpen: false, path: '', content: '// New component\n' });
        quickActionRef.current?.('scan');
      } else {
        addCaanMessage(`Failed to create file: ${data.error || `HTTP ${res.status}`}`);
      }
    } catch {
      addCaanMessage('Network error while creating file.');
    } finally {
      setIsLoading(false);
    }
  }, [createFileModal, systemState, setIsLoading, setCreateFileModal, quickActionRef, addCaanMessage, addLogEntry]);

  const handleDeployRepoSubmit = useCallback(async () => {
    const trimmedRepoName = deployRepoModal.repoName.trim();
    if (!trimmedRepoName) {
      addCaanMessage('Deployment cancelled. No repository name provided.');
      return;
    }
    const hasGithubAuth = Boolean(systemState.apiKeys.github || systemState.connectionStatus.github === 'connected');
    if (!hasGithubAuth) {
      addCaanMessage('GitHub token required.');
      return;
    }

    setDeployRepoModal((prev) => ({ ...prev, isOpen: false }));
    setDeployStatus('deploying');
    setIsLoading(true);
    addCaanMessage(
      `Creating new repository: ${trimmedRepoName}...\n\nThis may take several minutes. The Dalek Brain Engine is preparing the deployment package.`
    );
    addSystemMessage('DEPLOY: Assembling enhancement files for new repository...');

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10 * 60 * 1000);

      const res = await fetch('/api/github/create-repo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          token: systemState.apiKeys.github,
          repoName: trimmedRepoName,
        }),
      });
      clearTimeout(timeoutId);
      const data = await res.json();

      if (res.ok && data.success) {
        setDeployStatus('success');
        const pushed = data.pushed || 0;
        const total = data.total || 0;
        addCaanMessage(
          `DEPLOYMENT COMPLETE.\n\nRepository: ${data.fullName || trimmedRepoName}\nURL: ${data.url || 'N/A'}\nFiles deployed: ${pushed}/${total}\n\nRepository deployed.`
        );
        addLogEntry('APPROVE', `Deployed new repo: ${data.fullName || trimmedRepoName} (${pushed}/${total} files)`);
      } else {
        setDeployStatus('error');
        const failInfo =
          data.failures && data.failures.length > 0
            ? `\n\nFailed files (${data.failed}):\n${data.failures
                .slice(0, 5)
                .map((f: { file: string; error?: string }) => `  - ${f.file}: ${f.error || 'unknown'}`)
                .join('\n')}${data.failed > 5 ? `\n  ... and ${data.failed - 5} more` : ''}`
            : '';
        addCaanMessage(`Deployment failed: ${data.error || `HTTP ${res.status}`}${failInfo}`);
        addLogEntry('ERROR', `Deploy failed: ${data.error || `HTTP ${res.status}`}`);
      }
    } catch (err) {
      setDeployStatus('error');
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      addCaanMessage(isTimeout ? 'Deployment timed out. Try again.' : 'NETWORK ANOMALY. Deployment could not be transmitted.');
      addLogEntry('ERROR', isTimeout ? 'Deploy timeout.' : 'Deploy network error.');
    } finally {
      setIsLoading(false);
      setTimeout(() => setDeployStatus('idle'), 5000);
    }
  }, [
    deployRepoModal.repoName,
    systemState.apiKeys.github,
    systemState.connectionStatus.github,
    setDeployRepoModal,
    setDeployStatus,
    setIsLoading,
    addCaanMessage,
    addSystemMessage,
    addLogEntry,
  ]);

  return {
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
  };
}
