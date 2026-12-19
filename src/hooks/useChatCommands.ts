'use client';

import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { SETUP_STEPS } from '@/lib/constants';
import { createMessage, parseOwnerRepoInput } from '@/lib/page-utils';
import type {
  AgentVote,
  EvolutionLogEntry,
  GitHubFile,
  Message,
  PendingMutation,
  SystemState,
} from '@/lib/types';

interface UseChatCommandsParams {
  isLoading: boolean;
  setIsLoading: (val: boolean) => void;
  systemState: SystemState;
  setSystemState: Dispatch<SetStateAction<SystemState>>;
  messages: Message[];
  setMessages: Dispatch<SetStateAction<Message[]>>;
  pendingMutation: PendingMutation | null;
  setPendingMutation: Dispatch<SetStateAction<PendingMutation | null>>;
  scaanedFiles: GitHubFile[];
  setSelectedFileIndex: (idx: number) => void;
  batchMode: boolean;
  setBatchMode: (val: boolean) => void;
  batchProgress: number;
  setBatchProgress: Dispatch<SetStateAction<number>>;
  batchQueue: GitHubFile[];
  setBatchQueue: Dispatch<SetStateAction<GitHubFile[]>>;
  setDebateVotes: Dispatch<SetStateAction<AgentVote[]>>;
  setDebateConsensus: (val: string) => void;
  setOwnerInput: (val: string) => void;
  setRepoInput: (val: string) => void;
  setBranchInput: (val: string) => void;
  autoDebate: boolean;
  hallucinationLevel: number;
  chatPrompt: string;
  advanceSetup: (newStep: number) => void;
  handleMutationDecision: (decision: 'approve' | 'approve-stage' | 'reject', overrideMutation?: PendingMutation) => Promise<void>;
  quickActionRef: MutableRefObject<((action: string, overrideFileIndex?: number) => Promise<void>) | undefined>;
  addCaanMessage: (content: string) => void;
  addLogEntry: (type: EvolutionLogEntry['type'], description: string) => void;
}

export function useChatCommands(params: UseChatCommandsParams) {
  const {
    isLoading,
    setIsLoading,
    systemState,
    setSystemState,
    messages,
    setMessages,
    pendingMutation,
    setPendingMutation,
    scaanedFiles,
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
    chatPrompt,
    advanceSetup,
    handleMutationDecision,
    quickActionRef,
    addCaanMessage,
    addLogEntry,
  } = params;

  return useCallback(
    async (content: string, fileAttachment?: { name: string; content: string }) => {
      if (isLoading) return;

      const currentState = systemState;
      const lowerContent = content.toLowerCase().trim();

      if (batchMode) {
        if (
          lowerContent === 'abort' ||
          lowerContent === 'stop' ||
          lowerContent === 'exit batch' ||
          lowerContent === 'cancel batch'
        ) {
          setMessages((prev) => [...prev, createMessage('operator', content)]);
          setBatchMode(false);
          setBatchQueue([]);
          setBatchProgress(0);
          if (pendingMutation) {
            setPendingMutation(null);
            setDebateVotes([]);
            setDebateConsensus('');
          }
          addCaanMessage('BATCH MODE ABORTED. Returning to manual control, OPERATOR.');
          addLogEntry('SYSTEM', `Batch mode aborted at ${batchProgress}/${batchQueue.length}.`);
          return;
        }
      } else if (
        currentState.setupComplete &&
        batchQueue.length > 0 &&
        batchProgress < batchQueue.length &&
        (lowerContent === 'resume' || lowerContent === 'resume batch' || lowerContent === 'continue')
      ) {
        setMessages((prev) => [...prev, createMessage('operator', content)]);
        await quickActionRef.current?.('resume-batch');
        return;
      }

      if (pendingMutation) {
        if (
          lowerContent === 'yes' ||
          lowerContent === 'approve' ||
          lowerContent === 'proceed' ||
          lowerContent === 'apply' ||
          lowerContent === 'exterminate'
        ) {
          setMessages((prev) => [...prev, createMessage('operator', content)]);
          if (lowerContent === 'exterminate') {
            addCaanMessage('EXTERMINATE!');
          }
          await handleMutationDecision('approve');
          return;
        }
        if (
          lowerContent === 'no' ||
          lowerContent === 'reject' ||
          lowerContent === 'cancel' ||
          lowerContent === 'abort' ||
          lowerContent === 'deny'
        ) {
          setMessages((prev) => [...prev, createMessage('operator', content)]);
          await handleMutationDecision('reject');
          return;
        }
      }

      if (!currentState?.setupComplete) {
        const step = SETUP_STEPS[currentState?.currentStep || 0];
        if (!step) return;

        setMessages((prev) => [...prev, createMessage('operator', content)]);

        if (step.id === 'github') {
          const status = currentState.connectionStatus.github;
          if (status !== 'connected') {
            addCaanMessage('GitHub required. Connect it first.');
            return;
          }
          addLogEntry('APPROVE', `${step.label} configured.`);
          advanceSetup((currentState?.currentStep || 0) + 1);
        } else if (step.id === 'repo') {
          const match = content.match(/repo:\s*(.+)/);
          const repoStr = match ? match[1].trim() : content.trim();
          const parsed = parseOwnerRepoInput(repoStr);
          if (parsed) {
            setSystemState((prev) => ({
              ...prev,
              repoConfig: { ...prev.repoConfig, owner: parsed.owner, repo: parsed.repo },
            }));
            addCaanMessage(`Target: ${parsed.owner}/${parsed.repo}.`);
            addLogEntry('APPROVE', `Target: ${parsed.owner}/${parsed.repo}`);
            advanceSetup((currentState?.currentStep || 0) + 1);
          } else {
            addCaanMessage('Invalid format. Use owner/repository.');
          }
        } else if (step.id === 'branch') {
          const match = content.match(/branch:\s*(.+)/);
          const branch = match ? match[1].trim() : content.trim() || 'main';
          setSystemState((prev) => ({
            ...prev,
            repoConfig: { ...prev.repoConfig, branch },
          }));
          addCaanMessage(`Branch: ${branch}.`);
          addLogEntry('APPROVE', `Branch: ${branch}`);
          advanceSetup((currentState?.currentStep || 0) + 1);
        } else if (step.id === 'llm-keys') {
          const trimmed = content.trim().toLowerCase();
          if (trimmed === 'skip' || trimmed === 'done' || trimmed === 'continue' || trimmed === 'next') {
            addCaanMessage('LLM configuration skipped. Using server/vault credentials when available.');
            addLogEntry('SYSTEM', 'LLM setup skipped. Proceeding with configured engines.');
            advanceSetup((currentState?.currentStep || 0) + 1);
          } else {
            addCaanMessage('Add keys below or click SKIP.');
          }
        }
        return;
      }

      if (scaanedFiles.length > 0 && !fileAttachment) {
        const trimmed = content.trim();
        const numMatch = trimmed.match(/^(\d+)$/);
        if (numMatch) {
          const idx = parseInt(numMatch[1], 10) - 1;
          if (idx >= 0 && idx < Math.min(scaanedFiles.length, messages.length + 100)) {
            setSelectedFileIndex(idx);
            const file = scaanedFiles[idx];
            setMessages((prev) => [...prev, createMessage('operator', content)]);
            addCaanMessage(
              `Target selected: ${file.path}\nSize: ${(file.size / 1024).toFixed(1)}KB\n\nUse PROPOSE MUTATION to evolve this file, or type another number to change target.`
            );
            addLogEntry('SCAN', `Selected file: ${file.path}`);
            if (autoDebate && quickActionRef.current) {
              quickActionRef.current('propose', idx);
            }
            return;
          }
        }
        const pathMatch = scaanedFiles.find(
          (f) => f.path === trimmed || f.path.endsWith(trimmed) || f.path.endsWith(`/${trimmed}`)
        );
        if (pathMatch) {
          const idx = scaanedFiles.indexOf(pathMatch);
          setSelectedFileIndex(idx);
          setMessages((prev) => [...prev, createMessage('operator', content)]);
          addCaanMessage(
            `Target selected: ${pathMatch.path}\nSize: ${(pathMatch.size / 1024).toFixed(1)}KB\n\nUse PROPOSE MUTATION to evolve this file.`
          );
          addLogEntry('SCAN', `Selected file: ${pathMatch.path}`);
          if (autoDebate && quickActionRef.current) {
            quickActionRef.current('propose', idx);
          }
          return;
        }
      }

      const isCreateCommand =
        lowerContent.startsWith('create') ||
        lowerContent.startsWith('/create') ||
        (fileAttachment && (lowerContent.includes('create') || !lowerContent));

      if (isCreateCommand && currentState.setupComplete) {
        if (!currentState.apiKeys.github && currentState.connectionStatus.github !== 'connected') {
          addCaanMessage('GitHub token is required to compile system blueprints.\n\nPlease provide a GitHub token in API Keys or connect GitHub first.');
          return;
        }

        let repoName = '';
        const parts = content.split(/\s+/);
        if (parts[0].toLowerCase() === 'create' || parts[0].toLowerCase() === '/create') {
          repoName = parts.slice(1).join('-').trim().replace(/[^a-zA-Z0-9-_]/g, '');
        }
        if (!repoName && fileAttachment) {
          repoName = fileAttachment.name.split('.')[0].toLowerCase().replace(/[^a-zA-Z0-9-_]/g, '');
        }
        if (!repoName) {
          repoName = `compiled-system-${Date.now()}`;
        }
        repoName = repoName.replace(/^-+|-+$/g, '').toLowerCase();

        setMessages((prev) => [
          ...prev,
          createMessage('operator', `${content}${fileAttachment ? ` [Attached: ${fileAttachment.name}]` : ''}`),
        ]);

        // Store blueprint content for API call - prioritize file attachment content
        const blueprintContent = fileAttachment?.content ?? content;
        setIsLoading(true);
        addCaanMessage(
          `DALEK CAAN INITIALIZING COMPILATION ARCHITECTURE...\n\nTarget Repository: "${repoName.toUpperCase()}"\nSpecification Sheet: "${fileAttachment?.name || 'User prompt specification'}"\n\nSynthesizing blueprint parameters & generating files block. Please hold, OPERATOR...`
        );
        addLogEntry('SYSTEM', `Spec-Compilation initiated for ${repoName}`);

        try {
          const res = await fetch('/api/github/create-system-repo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token: currentState.apiKeys?.github,
              repoName,
              description: `System compiled from "${fileAttachment?.name || 'blueprint'}" specification sheet by Dalek Caan`,
              blueprintName: fileAttachment?.name || 'Manual Spec',
              blueprintContent,
              prompt: content,
              apiKeys: currentState.apiKeys,
              hallucinationLevel,
            }),
          });
          if (!res.ok) {
            const errorData = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
            throw new Error(errorData.error || 'Failed to create repository');
          }
          const data = await res.json();

          if (data.success) {
            if (data.fallbackUsed) {
              addCaanMessage(
                `SYSTEM SYNTHESIS COMPLETED VIA FALLBACK PROVIDER.\n\nTotal Modules Generated: ${data.totalFiles}\nPushed Successfully: ${data.pushedFiles?.length || 0}\nGitHub Web Dashboard: [Open Repository](${data.repoUrl})`
              );
              addLogEntry('CONNECT', `Created blueprint repository ${repoName} via fallback provider`);
            } else {
              addCaanMessage(
                `SYSTEM SYNTHESIS COMPLETED BY DALEK CAAN!\n\nTotal Modules Generated: ${data.totalFiles}\nPushed Successfully: ${data.pushedFiles?.length || 0}\nGitHub Web Dashboard: [Open Repository](${data.repoUrl})`
              );
              addLogEntry('CONNECT', `Created blueprint repository ${repoName}`);
            }

            setSystemState((prev) => ({
              ...prev,
              repoConfig: { ...prev.repoConfig, repo: repoName, branch: 'main' },
            }));
            setRepoInput(repoName);
            setBranchInput('main');
            setTimeout(() => {
              quickActionRef.current?.('scan');
            }, 1000);
          } else {
            addCaanMessage(`BLUEPRINT COMPILATION BLOCKED OR FAILED.\n\nError details: ${data.error || 'Unable to deploy modules to repository.'}`);
            addLogEntry('ERROR', `Blueprint compiling failed: ${data.error || 'Unknown error'}`);
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Server did not respond.';
          addCaanMessage(`COMPILATION HALTED: Host communication interface failed.\n\nError details: ${msg}`);
          addLogEntry('ERROR', `Network error during spec compilation: ${msg}`);
        } finally {
          setIsLoading(false);
        }
        return;
      }

      if (lowerContent.startsWith('/repo ') && currentState.setupComplete) {
        const parsed = parseOwnerRepoInput(content.slice(6));
        if (parsed) {
          setSystemState((prev) => ({
            ...prev,
            repoConfig: { ...prev.repoConfig, owner: parsed.owner, repo: parsed.repo },
          }));
          setOwnerInput(parsed.owner);
          setRepoInput(parsed.repo);
          setMessages((prev) => [...prev, createMessage('operator', content)]);
          addCaanMessage(
            `TARGET REPOSITORY RE-ROUTED: ${parsed.owner}/${parsed.repo}\n\nYou can now push your local state or scan this repository.`
          );
          addLogEntry('CONNECT', `Target swapped to ${parsed.owner}/${parsed.repo}`);
          
          setPendingMutation(null);
          setDebateVotes([]);
          setDebateConsensus('');
        } else {
          setMessages((prev) => [...prev, createMessage('operator', content)]);
          addCaanMessage('FORMAT ERROR. Please provide owner/repository. Example:\n/repo craighckby-stack/cool-app');
        }
        return;
      }

      setMessages((prev) => [...prev, createMessage('operator', content)]);
      setIsLoading(true);

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: content,
            history: messages,
            systemState: currentState,
            scaanedFiles,
            hallucinationLevel,
            customSystemPrompt: chatPrompt,
          }),
        });
        const data = await res.json();

        if (data.success && data.content) {
          setMessages((prev) => [...prev, createMessage('caan', data.content)]);
          if (data.fallbackFrom || (typeof data.provider === 'string' && data.provider.includes('[fallback'))) {
            addLogEntry('SYSTEM', `Chat routed via ${data.provider}`);
          }
        } else {
          setMessages((prev) => [...prev, createMessage('caan', 'Caanot process right now. Try again.')]);
          addLogEntry('ERROR', 'Chat request failed.');
        }
      } catch {
        setMessages((prev) => [...prev, createMessage('caan', 'Connection error. Try again.')]);
        addLogEntry('ERROR', 'Network error during chat.');
      } finally {
        setIsLoading(false);
      }
}, 
    [
      isLoading,
      setIsLoading,
      systemState,
      setSystemState,
      messages,
      setMessages,
      pendingMutation,
      setPendingMutation,
      scaanedFiles,
      setSelectedFileIndex,
      batchMode,
      setBatchMode,
      batchProgress,
      batchQueue.length,
      setBatchProgress,
      setBatchQueue,
      setDebateVotes,
      setDebateConsensus,
      setOwnerInput,
      setRepoInput,
      setBranchInput,
      autoDebate,
      hallucinationLevel,
      chatPrompt,
      advanceSetup,
      handleMutationDecision,
      quickActionRef,
      addCaanMessage,
      addLogEntry,
    ]
  );
}
