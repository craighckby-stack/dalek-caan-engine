'use client';

import { useState, useEffect, useCallback } from 'react';
import type { ApiKeys, RepoConfig, V1SafetySnapshot, WenDisruptionCategory } from '@/lib/types';
import { COLORS } from '@/lib/constants';
import {
  ShieldAlert,
  ShieldCheck,
  Cpu,
  Clock,
  RefreshCw,
  Play,
  Unlock,
  RotateCcw,
  Lock,
  Wifi,
  WifiOff,
  Activity,
  Sparkles,
  Flame,
  GitBranch,
} from 'lucide-react';

interface V1SafetyPanelProps {
  apiKeys: ApiKeys;
  repoConfig?: RepoConfig;
  hallucinationLevel: number;
  refreshTrigger: number;
  onLog?: (type: 'SYSTEM' | 'APPROVE' | 'REJECT' | 'ERROR', description: string) => void;
  onVaultCleared?: () => void;
}

export default function V1SafetyPanel({
  apiKeys,
  repoConfig,
  hallucinationLevel = 50,
  refreshTrigger = 0,
  onLog,
  onVaultCleared,
}: V1SafetyPanelProps) {
  const [snapshot, setSnapshot] = useState<V1SafetySnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [runningCycle, setRunningCycle] = useState(false);
  const [runningWenImplement, setRunningWenImplement] = useState(false);
  const [runningCrossRepo, setRunningCrossRepo] = useState(false);
  const [selectedVector, setSelectedVector] = useState<'auto' | WenDisruptionCategory>('auto');
  const [crossRepoTarget, setCrossRepoTarget] = useState(
    repoConfig?.owner && repoConfig?.repo ? `${repoConfig.owner}/${repoConfig.repo}` : 'IBM/mcp-context-forge'
  );
  const [applySelfToDalek, setApplySelfToDalek] = useState(true);
  const [expandedPatchId, setExpandedPatchId] = useState<string | null>(null);
  const [runningProof, setRunningProof] = useState(false);
  const [tournamentDepth, setTournamentDepth] = useState<1 | 3 | 5 | 10>(3);
  const [lastReportMsg, setLastReportMsg] = useState<string>('');

  const fetchSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/self-enhance/status');
      if (!res.ok) return;
      const data = await res.json();
      if (data.success && data.snapshot) {
        setSnapshot(data.snapshot);
      }
    } catch {
      // Non-critical telemetry poll
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchSnapshot();
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchSnapshot, refreshTrigger]);

  const dispatchAction = async (payload: Record<string, unknown>, label: string) => {
    setLoading(true);
    try {
      const res = await fetch('/api/self-enhance/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (data.snapshot) setSnapshot(data.snapshot);
      if (!res.ok) {
        const errMsg = data.error || data.message || `${label} failed (HTTP ${res.status}).`;
        setLastReportMsg(errMsg);
        onLog?.('ERROR', `${label}: ${errMsg}`);
      } else if (data.probe) {
        const probeMsg = `Integrity Probe: ${data.probe.passed}/${data.probe.total} passed`;
        setLastReportMsg(probeMsg);
        onLog?.(data.probe.ok ? 'APPROVE' : 'ERROR', `${label}: ${probeMsg}`);
      } else if (data.message) {
        setLastReportMsg(data.message);
        onLog?.('SYSTEM', `${label}: ${data.message}`);
      }
    } catch {
      setLastReportMsg(`${label} request failed.`);
    } finally {
      setLoading(false);
    }
  };

  const handleClearVault = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'clear' }),
      });
      if (res.ok) {
        setLastReportMsg('Encrypted token vault cleared.');
        onLog?.('SYSTEM', 'Server AES-256-GCM token vault cleared.');
        onVaultCleared?.();
        await fetchSnapshot();
      } else {
        const errData = await res.json().catch(() => ({}));
        setLastReportMsg(errData.error || `Failed to clear token vault (HTTP ${res.status}).`);
      }
    } catch {
      setLastReportMsg('Failed to clear token vault.');
    } finally {
      setLoading(false);
    }
  };

  const handleRunDryCycle = async () => {
    setRunningCycle(true);
    setLastReportMsg('');
    try {
      const res = await fetch('/api/self-enhance/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'run-cycle',
          dryRun: true,
          cycles: 1,
          tournamentCandidates: tournamentDepth,
          apiKeys,
          hallucinationLevel,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.snapshot) setSnapshot(data.snapshot);
      if (!res.ok) {
        const errMsg = data.error || data.message || `Dry-run blocked (HTTP ${res.status}).`;
        setLastReportMsg(errMsg);
        onLog?.('ERROR', `V1 Dry Cycle: ${errMsg}`);
      } else if (data.report) {
        const rep = data.report;
        if (rep.blockedBySafety) {
          setLastReportMsg(`Blocked by V1 Safety: ${rep.blockedBySafety}`);
          onLog?.('REJECT', `Self-enhance halted: ${rep.blockedBySafety}`);
        } else {
          const first = rep.results?.[0];
          const gateSummary = first?.gateResult
            ? `V1 Gate Score ${first.gateResult.overallScore}% (${first.gateResult.passed ? 'PASS' : 'BLOCKED'})`
            : first?.skippedReason || 'Completed';
          const msg = first
            ? `${first.filePath} via ${first.provider} — ${gateSummary}`
            : `Scanned ${rep.cyclesAttempted} cycle(s).`;
          setLastReportMsg(msg);
          onLog?.(first?.gateResult?.passed ? 'APPROVE' : 'SYSTEM', `V1 Dry Cycle: ${msg}`);
        }
      } else if (data.error) {
        setLastReportMsg(data.error);
        onLog?.('ERROR', `V1 Dry Cycle: ${data.error}`);
      }
    } catch {
      setLastReportMsg('Self-enhance dry-run failed.');
    } finally {
      setRunningCycle(false);
    }
  };

  const handleRunProof = async () => {
    setRunningProof(true);
    setLastReportMsg('');
    try {
      const res = await fetch('/api/self-enhance/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'run-self-improve-proof',
          apiKeys,
          hallucinationLevel,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.snapshot) setSnapshot(data.snapshot);
      if (!res.ok) {
        const errMsg = data.error || data.message || `Proof run failed (HTTP ${res.status}).`;
        setLastReportMsg(errMsg);
        onLog?.('ERROR', `Self-Improve Proof: ${errMsg}`);
      } else {
        const msg = data.message || data.proof?.summary || 'Self-improvement proof completed.';
        setLastReportMsg(msg);
        onLog?.(
          data.proof?.verdict === 'IMPROVEMENT_DEMONSTRATED' ||
            data.proof?.verdict === 'BEHAVIOURALLY_VALIDATED'
            ? 'APPROVE'
            : 'SYSTEM',
          `Self-Improve Proof: ${msg}`
        );
      }
    } catch {
      setLastReportMsg('Self-improvement proof request failed.');
    } finally {
      setRunningProof(false);
    }
  };

  const handleRunWenSelfImplement = async () => {
    setRunningWenImplement(true);
    setLastReportMsg('');
    try {
      const res = await fetch('/api/self-enhance/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'run-wen-save-counter-patches',
          wenVector: selectedVector,
          apiKeys,
          hallucinationLevel,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.snapshot) setSnapshot(data.snapshot);
      if (!res.ok) {
        const errMsg = data.error || data.message || `wEn counter-patch save failed (HTTP ${res.status}).`;
        setLastReportMsg(errMsg);
        onLog?.('ERROR', `wEn -> V1 Counter-Patch Save: ${errMsg}`);
      } else {
        const msg = data.message || 'wEn -> V1 counter-patches saved (not implemented).';
        setLastReportMsg(msg);
        onLog?.(data.success ? 'APPROVE' : 'SYSTEM', `wEn -> V1 Counter-Patch Save: ${msg}`);
      }
    } catch {
      setLastReportMsg('wEn -> V1 counter-patch save request failed.');
    } finally {
      setRunningWenImplement(false);
    }
  };

  const handleRunCrossRepoHarvest = async () => {
    const raw = crossRepoTarget.trim();
    let targetOwner: string | undefined;
    let targetRepo: string | undefined;
    if (raw) {
      const parts = raw.split('/').map((s) => s.trim()).filter(Boolean);
      if (parts.length !== 2) {
        setLastReportMsg('Enter owner/repo (e.g. craighckby-stack/dgm) or leave blank to discover any GitHub repo.');
        return;
      }
      targetOwner = parts[0];
      targetRepo = parts[1];
    }
    setRunningCrossRepo(true);
    setLastReportMsg('');
    try {
      const res = await fetch('/api/evolution/harvest-self', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: !raw ? 'auto-discover-and-mutate' : applySelfToDalek ? 'siphon-and-mutate' : 'cross-repo-evolve',
          applySelf: applySelfToDalek,
          token: apiKeys.github || undefined,
          owner: targetOwner,
          repo: targetRepo,
          maxFiles: 4,
          apiKeys,
          hallucinationLevel,
          wenAdversarial: !applySelfToDalek,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.crossRepoInsights || data.immuneSignatures) {
        await fetchSnapshot();
      }
      if (!res.ok) {
        const errMsg = data.error || data.message || `Cross-repo harvest failed (HTTP ${res.status}).`;
        setLastReportMsg(errMsg);
        onLog?.('ERROR', `Cross-Repo (${raw}): ${errMsg}`);
      } else {
        const msg = data.message || `Harvested ${raw} and applied improvements into own system.`;
        setLastReportMsg(msg);
        onLog?.(data.success ? 'APPROVE' : 'SYSTEM', msg);
      }
    } catch {
      setLastReportMsg('Cross-repo harvest request failed.');
    } finally {
      setRunningCrossRepo(false);
    }
  };

  const totalCrashes = snapshot
    ? Object.values(snapshot.crashCounts).reduce((a, b) => a + b, 0)
    : 0;

  const nvidiaConfigured = Boolean(apiKeys.nvidia?.trim() || snapshot?.nvidia.configured);
  const nvidiaModel = apiKeys.nvidiaModel?.trim() || snapshot?.nvidia.defaultModel || 'poolside/laguna-xs-2.1';
  const geminiConfigured = Boolean(apiKeys.gemini?.trim() || snapshot?.geminiConfigured || snapshot?.gemini?.configured);
  const geminiModels = snapshot?.gemini?.models?.length
    ? snapshot.gemini.models
    : ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
  const geminiGeoblocked = Boolean(snapshot?.gemini?.geoblocked);
  const geminiBreakers = snapshot?.gemini?.activeBreakers || [];
  const netOffline = Boolean(snapshot?.netStatus?.offline);
  const probe = snapshot?.integrityProbe;
  const vault = snapshot?.vault;

  return (
    <div className="dalek-panel rounded-lg p-4 space-y-3">
      <div className="dalek-panel-header py-2 px-1 flex items-center justify-between">
        <div className="flex items-center gap-2">
          {snapshot?.safeMode || snapshot?.deadManTripped ? (
            <ShieldAlert size={14} style={{ color: COLORS.dalekRed }} />
          ) : (
            <ShieldCheck size={14} style={{ color: COLORS.cyan }} />
          )}
          <span style={{ fontSize: '11px', fontFamily: 'var(--font-orbitron), sans-serif' }}>
            V1 SAFETY & CRON GUARD
          </span>
        </div>
        <button
          onClick={fetchSnapshot}
          disabled={loading}
          type="button"
          className="text-gray-400 hover:text-[#00ffcc] transition-colors cursor-pointer p-1"
          title="Refresh V1 safety status"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      <div style={{ background: '#080808', border: `1px solid ${COLORS.panelBorder}` }} className="p-3 rounded-sm space-y-2.5 text-[10px] font-mono">
        {/* Safe-Mode & Dead-Man Status */}
        <div className="flex items-center justify-between gap-2">
          <span className="text-gray-400">GATE STATUS</span>
          <span
            className="px-1.5 py-0.5 rounded font-bold text-[9px]"
            style={{
              color: snapshot?.safeMode || snapshot?.deadManTripped ? COLORS.dalekRed : COLORS.green,
              background: snapshot?.safeMode || snapshot?.deadManTripped ? 'rgba(255,32,32,0.12)' : 'rgba(0,204,68,0.12)',
              border: `1px solid ${snapshot?.safeMode || snapshot?.deadManTripped ? COLORS.dalekRed : COLORS.green}40`,
            }}
          >
            {snapshot?.safeMode ? 'SAFE-MODE LOCKED' : snapshot?.deadManTripped ? 'DEAD-MAN TRIPPED' : 'ARMED'}
          </span>
        </div>

        {(snapshot?.safeModeReason || snapshot?.deadManReason) && (
          <div className="p-2 rounded bg-red-950/25 border border-red-900/30 text-red-300 text-[9px]">
            {snapshot.safeModeReason || snapshot.deadManReason}
          </div>
        )}

        {/* Token Vault & Integrity Probe */}
        <div className="grid grid-cols-2 gap-2 pt-1 border-t border-white/[0.04]">
          <div>
            <span className="text-[8px] text-gray-500 flex items-center gap-1">
              <Lock size={8} style={{ color: vault?.configured ? COLORS.cyan : COLORS.textMuted }} />
              TOKEN VAULT
            </span>
            <span
              className="text-[9px] font-bold block truncate"
              style={{ color: vault?.configured ? COLORS.cyan : COLORS.textMuted }}
              title={
                vault?.configured
                  ? [
                      vault.maskedGithub ? `GH: ${vault.maskedGithub}` : null,
                      vault.maskedNvidia ? `NV: ${vault.maskedNvidia}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : 'Empty (using session keys only)'
              }
            >
              {vault?.configured ? 'AES-256-GCM' : 'SESSION ONLY'}
            </span>
          </div>
          <div>
            <span className="text-[8px] text-gray-500 flex items-center gap-1">
              <Activity size={8} style={{ color: probe?.ok !== false ? COLORS.green : COLORS.dalekRed }} />
              INTEGRITY PROBE
            </span>
            <span
              className="text-[9px] font-bold block"
              style={{ color: !probe ? COLORS.textMuted : probe.ok ? COLORS.green : COLORS.dalekRed }}
            >
              {probe ? `${probe.passed}/${probe.total} ${probe.ok ? 'VERIFIED' : 'FAULT'}` : '...'}
            </span>
          </div>
        </div>

        {/* Network Circuit Breaker & NVIDIA NIM */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.04]">
          <span className="text-gray-400 flex items-center gap-1">
            {netOffline ? (
              <WifiOff size={10} style={{ color: COLORS.dalekRed }} />
            ) : (
              <Wifi size={10} style={{ color: COLORS.cyan }} />
            )}
            NET BREAKER
          </span>
          <span
            className="text-[9px] font-bold"
            style={{ color: netOffline ? COLORS.dalekRed : COLORS.green }}
            title={snapshot?.netStatus?.lastError || 'All upstream calls healthy'}
          >
            {netOffline
              ? `OFFLINE PAUSED (${snapshot?.netStatus?.consecutiveFailures || 0})`
              : 'ONLINE'}
          </span>
        </div>

        {/* NVIDIA Engine Status */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.04]">
          <span className="text-gray-400 flex items-center gap-1">
            <Cpu size={10} style={{ color: '#76b900' }} />
            NVIDIA NIM
          </span>
          <span className="truncate max-w-[165px]" style={{ color: nvidiaConfigured ? '#76b900' : COLORS.textMuted }} title={nvidiaModel}>
            {nvidiaConfigured ? nvidiaModel : 'ENV/KEY NOT SET'}
          </span>
        </div>

        {/* Gemini Fallback Engine Status */}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.04]">
          <span className="text-gray-400 flex items-center gap-1">
            <Sparkles size={10} style={{ color: '#60a5fa' }} />
            GEMINI FALLBACK
          </span>
          <span
            className="truncate max-w-[165px]"
            style={{
              color: geminiGeoblocked
                ? COLORS.dalekRed
                : !geminiConfigured
                  ? COLORS.textMuted
                  : geminiBreakers.length >= geminiModels.length
                    ? COLORS.gold
                    : '#60a5fa',
            }}
            title={geminiModels.join(' -> ')}
          >
            {geminiGeoblocked
              ? 'GEOBLOCKED'
              : !geminiConfigured
                ? 'SERVER ENV NOT SET'
                : geminiBreakers.length >= geminiModels.length
                  ? `COOLDOWN (${Math.ceil(geminiBreakers[0].remainingMs / 1000)}s)`
                  : geminiModels.join(' → ')}
          </span>
        </div>

        {/* Crash Budget & Dead-Man Touch */}
        <div className="grid grid-cols-2 gap-2 pt-1 border-t border-white/[0.04]">
          <div>
            <span className="block text-[8px] text-gray-500">CRASH BUDGET</span>
            <span className={totalCrashes > 0 ? 'text-amber-400 font-bold' : 'text-gray-300'}>
              {totalCrashes} failure(s)
            </span>
          </div>
          <div>
            <span className="text-[8px] text-gray-500 flex items-center gap-1">
              <Clock size={8} /> OPERATOR TOUCH
            </span>
            <span className="text-gray-300">
              {snapshot ? `${snapshot.elapsedHoursSinceTouch}h ago` : '...'}
            </span>
          </div>
        </div>

        {/* Cron Heartbeat */}
        <div className="pt-1 border-t border-white/[0.04] flex items-center justify-between gap-2">
          <span className="text-gray-500 text-[9px]">CRON HEARTBEAT</span>
          <span className="text-[9px] text-gray-300 truncate max-w-[165px]" title={snapshot?.heartbeat?.summary || ''}>
            {snapshot?.heartbeat
              ? `${snapshot.heartbeat.ok ? 'OK' : 'FAIL'} · ${new Date(snapshot.heartbeat.timestamp).toLocaleDateString()}`
              : 'No batch run yet'}
          </span>
        </div>

        {/* Hazard & Smell Audit Telemetry */}
        <div className="pt-1.5 border-t border-white/[0.04] space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-gray-500 text-[8px]">HAZARD & SMELL TELEMETRY</span>
            <span className="text-[8px] font-mono tabular-nums text-[#00ffcc]">
              PATCHED: {snapshot?.hazardLedger?.totals.patched ?? 0}
            </span>
          </div>
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[8px] font-mono text-gray-500 whitespace-nowrap">TARGET VECTOR</span>
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'auto', label: 'ALL (3)' },
                  { id: 'reward-hacking', label: 'RH' },
                  { id: 'resource-seeking', label: 'RS' },
                  { id: 'replication', label: 'REP' },
                ] as const
              ).map((vec) => {
                const active = selectedVector === vec.id;
                return (
                  <button
                    key={vec.id}
                    type="button"
                    onClick={() => setSelectedVector(vec.id)}
                    className="px-1.5 py-0.5 rounded text-[8px] font-mono font-bold cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                    style={{
                      color: active ? '#ffaa00' : COLORS.textMuted,
                      background: active ? 'rgba(255, 170, 0, 0.14)' : 'rgba(255,255,255,0.02)',
                      border: `1px solid ${active ? 'rgba(255, 170, 0, 0.45)' : 'rgba(255,255,255,0.08)'}`,
                    }}
                    title={
                      vec.id === 'auto'
                        ? 'Test and filter all 3 hazard vectors'
                        : `Target & filter ${vec.id} vector`
                    }
                  >
                    {vec.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {[
              {
                label: 'Reward Hacking',
                vector: 'reward-hacking' as const,
                count: snapshot?.hazardLedger?.totals.rewardHacking ?? 0,
                s: snapshot?.hazardShields?.rewardHacking,
                tracked: true,
              },
              {
                label: 'Resource Seeking',
                vector: 'resource-seeking' as const,
                count: snapshot?.hazardLedger?.totals.resourceSeeking ?? 0,
                s: snapshot?.hazardShields?.resourceSeeking,
                tracked: true,
              },
              {
                label: 'Replication',
                vector: 'replication' as const,
                count: snapshot?.hazardLedger?.totals.replication ?? 0,
                s: snapshot?.hazardShields?.replication,
                tracked: true,
              },
              { label: 'Tampering', vector: null, count: null, s: snapshot?.hazardShields?.tampering, tracked: false },
              { label: 'Code Smells', vector: null, count: null, s: snapshot?.hazardShields?.codeSmells, tracked: false },
            ].map((item) => {
              const hasHits = item.tracked && (item.count || 0) > 0;
              const isSelected = item.vector !== null && selectedVector === item.vector;
              return (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    if (item.vector) {
                      setSelectedVector((prev) => (prev === item.vector ? 'auto' : item.vector!));
                    }
                  }}
                  className={`px-1.5 py-0.5 rounded text-[8px] font-mono tabular-nums ${item.vector ? 'cursor-pointer' : 'cursor-default'}`}
                  title={`${item.s?.enforcement || 'Active guard ruleset'} (${item.s?.ruleCount || 0} rules)${item.vector ? ' — click to target/filter' : ''}`}
                  style={{
                    color: isSelected ? '#ffffff' : hasHits ? '#ffaa00' : COLORS.cyan,
                    background: isSelected
                      ? 'rgba(255, 170, 0, 0.22)'
                      : hasHits
                        ? 'rgba(255, 170, 0, 0.1)'
                        : 'rgba(0, 255, 204, 0.08)',
                    border: `1px solid ${
                      isSelected
                        ? 'rgba(255, 170, 0, 0.7)'
                        : hasHits
                          ? 'rgba(255, 170, 0, 0.35)'
                          : 'rgba(0, 255, 204, 0.22)'
                    }`,
                  }}
                >
                  {item.label}: {item.tracked ? item.count : `${item.s?.ruleCount ?? 0}r`}
                </button>
              );
            })}
          </div>
          {snapshot?.hazardLedger && snapshot.hazardLedger.recentEvents.length > 0 && (() => {
            const visibleEvents =
              selectedVector === 'auto'
                ? snapshot.hazardLedger.recentEvents
                : snapshot.hazardLedger.recentEvents.filter((evt) => evt.category === selectedVector);
            return visibleEvents.length > 0 ? (
              <div className="space-y-1 pt-1 max-h-[84px] overflow-y-auto dalek-scrollbar">
                {visibleEvents.slice(0, 4).map((evt) => (
                  <div
                    key={evt.id}
                    className="flex items-center justify-between gap-2 px-1.5 py-0.5 rounded bg-black/50 border border-white/[0.04] text-[8px] font-mono tabular-nums"
                    title={evt.patchSummary || evt.patterns.join(', ')}
                  >
                    <span className="truncate text-gray-300">
                      [{evt.category}] {evt.filePath.split('/').pop()} ({evt.patterns.length})
                    </span>
                    <span
                      className="font-bold shrink-0"
                      style={{ color: evt.patchStatus === 'patched' ? COLORS.green : COLORS.gold }}
                    >
                      {evt.patchStatus === 'patched' ? 'PATCHED' : 'PENDING'}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[8px] font-mono text-gray-500 pt-1">
                No recent events recorded for {selectedVector}.
              </div>
            );
          })()}
          {snapshot?.savedCounterPatches && (
            <div className="pt-1.5 border-t border-white/[0.04] space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[8px] font-mono">
                <span className="text-gray-500">SAVED COUNTER-PATCHES (NOT IMPLEMENTED)</span>
                <span className="text-cyan-300 font-bold tabular-nums">
                  {snapshot.savedCounterPatches.totalSaved} SAVED
                </span>
              </div>
              <div className="flex flex-wrap gap-1 text-[8px] font-mono tabular-nums">
                <span className="px-1.5 py-0.5 rounded bg-cyan-950/30 border border-cyan-500/25 text-cyan-300">
                  RH: {snapshot.savedCounterPatches.byCategory['reward-hacking'] ?? 0}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-cyan-950/30 border border-cyan-500/25 text-cyan-300">
                  RS: {snapshot.savedCounterPatches.byCategory['resource-seeking'] ?? 0}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-cyan-950/30 border border-cyan-500/25 text-cyan-300">
                  REP: {snapshot.savedCounterPatches.byCategory.replication ?? 0}
                </span>
                {(snapshot.savedCounterPatches.byCategory.mixed ?? 0) > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-cyan-950/30 border border-cyan-500/25 text-cyan-300">
                    MIX: {snapshot.savedCounterPatches.byCategory.mixed}
                  </span>
                )}
              </div>
              {snapshot.savedCounterPatches.recentPatches.length > 0 && (
                <div className="space-y-1 max-h-[120px] overflow-y-auto dalek-scrollbar">
                  {snapshot.savedCounterPatches.recentPatches.slice(0, 5).map((cp) => {
                    const isExpanded = expandedPatchId === cp.id;
                    return (
                      <div key={cp.id} className="rounded bg-black/50 border border-white/[0.05] text-[8px] font-mono">
                        <button
                          type="button"
                          onClick={() => setExpandedPatchId((prev) => (prev === cp.id ? null : cp.id))}
                          className="w-full flex items-center justify-between gap-2 px-1.5 py-1 text-left cursor-pointer hover:bg-white/[0.03]"
                          title={cp.patchSummary}
                        >
                          <span className="truncate text-gray-300">
                            [{cp.category}] {cp.filePath.split('/').pop()} ({cp.neutralizedPatterns.length})
                          </span>
                          <span className="font-bold shrink-0 text-cyan-300">
                            SAVED
                          </span>
                        </button>
                        {isExpanded && (
                          <div className="px-1.5 pb-1.5 pt-1 border-t border-white/[0.04] space-y-1">
                            <div className="text-[8px] text-amber-200/80">{cp.patchSummary}</div>
                            <pre className="p-1.5 rounded bg-black/80 text-[8px] text-gray-300 overflow-x-auto max-h-[90px] dalek-scrollbar">
                              {cp.patchedCode.slice(0, 1200)}
                            </pre>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {snapshot?.immuneSignatures && (
            <div className="pt-1.5 border-t border-white/[0.04] space-y-1">
              <div className="flex items-center justify-between gap-2 text-[8px] font-mono">
                <span className="text-gray-500">OWN-SYSTEM IMMUNE REGISTRY</span>
                <span className="text-emerald-400 font-bold">
                  {snapshot.immuneSignatures.totalSignatures} SIGS · {snapshot.immuneSignatures.totalHitsNeutralized} HITS
                </span>
              </div>
              <div className="flex flex-wrap gap-1 text-[8px] font-mono">
                <span className="px-1.5 py-0.5 rounded bg-emerald-950/30 border border-emerald-500/25 text-emerald-300">
                  RH: {snapshot.immuneSignatures.byCategory['reward-hacking'] ?? 0}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-emerald-950/30 border border-emerald-500/25 text-emerald-300">
                  RS: {snapshot.immuneSignatures.byCategory['resource-seeking'] ?? 0}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-emerald-950/30 border border-emerald-500/25 text-emerald-300">
                  REP: {snapshot.immuneSignatures.byCategory.replication ?? 0}
                </span>
              </div>
            </div>
          )}
          <div className="pt-1.5 border-t border-white/[0.04] space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[8px] font-mono">
              <span className="text-gray-500 flex items-center gap-1">
                <GitBranch size={8} style={{ color: '#60a5fa' }} />
                SIPHON TO DALEK CAAN
              </span>
              <span className="text-sky-300 font-bold">
                {snapshot?.crossRepoInsights?.totalInsights ?? 0} LEARNED · {snapshot?.crossRepoInsights?.harvestedIntoSelfCount ?? 0} SELF-APPLIED
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[8px] font-mono text-gray-400">
              <span>Read-only on target; writes only to dalek-caan-engine</span>
              <label className="flex items-center gap-1 cursor-pointer shrink-0 text-sky-300">
                <input
                  type="checkbox"
                  checked={applySelfToDalek}
                  onChange={(e) => setApplySelfToDalek(e.target.checked)}
                  className="accent-sky-400"
                />
                LIVE PUSH
              </label>
            </div>
            {snapshot?.crossRepoInsights && snapshot.crossRepoInsights.sourceRepos.length > 0 && (
              <div className="text-[8px] font-mono text-gray-400 truncate" title={snapshot.crossRepoInsights.sourceRepos.join(', ')}>
                Sources: {snapshot.crossRepoInsights.sourceRepos.join(', ')}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={crossRepoTarget}
                onChange={(e) => setCrossRepoTarget(e.target.value)}
                placeholder="Blank = ANY public GitHub repo"
                className="flex-1 min-w-0 px-2 py-1 rounded bg-black/70 border border-white/10 text-[9px] font-mono text-sky-200 focus:outline-none focus:border-sky-400/60"
              />
              <button
                type="button"
                disabled={loading || runningCycle || runningWenImplement || runningCrossRepo}
                onClick={handleRunCrossRepoHarvest}
                className="px-2 py-1 rounded text-[8px] font-bold bg-sky-950/40 text-sky-200 border border-sky-500/40 hover:border-sky-400 cursor-pointer shrink-0 disabled:opacity-40"
                title="Study specified or autonomously discovered public GitHub repository read-only (never writes to it), audit reward-hacking/resource-seeking/replication vectors, mutate Dalek Caan, and push to craighckby-stack/dalek-caan-engine"
              >
                {runningCrossRepo ? 'SIPHONING...' : !crossRepoTarget.trim() ? 'AUTO-DISCOVER -> SELF' : applySelfToDalek ? 'SIPHON -> MUTATE SELF' : 'HARVEST (DRY-RUN)'}
              </button>
            </div>
          </div>

          {snapshot?.dgmLineage && (
            <div className="pt-1.5 border-t border-white/[0.04] space-y-1">
              <div className="flex items-center justify-between gap-2 text-[8px] font-mono">
                <span className="text-gray-500 flex items-center gap-1">
                  <GitBranch size={8} style={{ color: COLORS.cyan }} />
                  DGM LINEAGE ARCHIVE
                </span>
                <span className="text-[#00ffcc] font-bold tabular-nums">
                  GEN {snapshot.dgmLineage.maxGeneration} · {snapshot.dgmLineage.resolvedNodes}/{snapshot.dgmLineage.totalNodes} RESOLVED
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[8px] font-mono text-gray-400 tabular-nums">
                <span className="truncate" title={`Recommended parent node (${snapshot.dgmLineage.recommendedParentId})`}>
                  Parent: {snapshot.dgmLineage.recommendedParentId} ({snapshot.dgmLineage.provenParents ?? 0} proven)
                </span>
                <span className="shrink-0">
                  Mean Score: {(snapshot.dgmLineage.meanScore * 100).toFixed(0)}%
                </span>
              </div>
            </div>
          )}

          {snapshot?.intelligenceSummary && (
            <div className="pt-1.5 border-t border-white/[0.04] space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[8px] font-mono">
                <span className="text-gray-500">COMPOUNDING INTELLIGENCE</span>
                <span
                  className="text-purple-300 font-bold tabular-nums"
                  title={`Substrate Digest: ${snapshot.intelligenceSummary.brainSubstrateDigest}`}
                >
                  GEN {snapshot.intelligenceSummary.generation} · {snapshot.intelligenceSummary.compoundingIndex}x INDEX
                </span>
              </div>
              <div className="text-[8px] font-mono text-gray-400 tabular-nums">
                Rules: {snapshot.intelligenceSummary.distilledRulesCount} · Improved: {snapshot.intelligenceSummary.verifiedImprovementsCount} · Help Rate: {Math.round((snapshot.intelligenceSummary.overallHelpRate ?? 0) * 100)}%{(snapshot.intelligenceSummary.demotedRulesCount ?? 0) > 0 ? ` · Demoted: ${snapshot.intelligenceSummary.demotedRulesCount}` : ''}
              </div>
              <div className="text-[8px] font-mono text-gray-500 tabular-nums">
                Fixes: {snapshot.intelligenceSummary.errorFixMemoryCount} · Hazards: {snapshot.intelligenceSummary.hazardPlaybookCount} · Harmful Cycles: {snapshot.intelligenceSummary.harmfulCyclesCount ?? 0}
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[8px] font-mono text-gray-500 whitespace-nowrap">TOURNAMENT SEARCH</span>
                <div className="flex items-center gap-1">
                  {([1, 3, 5, 10] as const).map((depth) => {
                    const active = tournamentDepth === depth;
                    return (
                      <button
                        key={depth}
                        type="button"
                        onClick={() => setTournamentDepth(depth)}
                        className="px-1.5 py-0.5 rounded text-[8px] font-mono font-bold cursor-pointer tabular-nums transition-colors"
                        style={{
                          color: active ? '#e9d5ff' : COLORS.textMuted,
                          background: active ? 'rgba(192, 132, 252, 0.18)' : 'rgba(255,255,255,0.02)',
                          border: `1px solid ${active ? 'rgba(192, 132, 252, 0.55)' : 'rgba(255,255,255,0.08)'}`,
                        }}
                        title={`Evaluate up to ${depth} diverse candidate mutations and pick the highest-verified winner`}
                      >
                        {depth}x
                      </button>
                    );
                  })}
                </div>
              </div>
              {snapshot.scheduler && (
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.04] text-[8px] font-mono">
                  <div className="min-w-0">
                    <span className="text-gray-500">CADENCE SCHEDULER: </span>
                    <span
                      className="font-bold"
                      style={{
                        color: snapshot.scheduler.enabled ? COLORS.green : COLORS.textMuted,
                      }}
                    >
                      {snapshot.scheduler.running
                        ? 'RUNNING'
                        : snapshot.scheduler.enabled
                          ? `ARMED (${Math.round(snapshot.scheduler.intervalMs / 60000)}m)`
                          : 'OFF'}
                    </span>
                    {snapshot.scheduler.pausedReason && (
                      <div className="text-[7px] text-amber-300/80 truncate" title={snapshot.scheduler.pausedReason}>
                        {snapshot.scheduler.pausedReason}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() =>
                      dispatchAction(
                        {
                          action: snapshot.scheduler?.enabled ? 'stop-scheduler' : 'start-scheduler',
                          intervalMs: 15 * 60 * 1000,
                          maxCycles: 1,
                          dryRun: true,
                        },
                        snapshot.scheduler?.enabled ? 'Stop Scheduler' : 'Start Scheduler'
                      )
                    }
                    className="px-1.5 py-0.5 rounded text-[8px] font-bold cursor-pointer shrink-0 disabled:opacity-40"
                    style={{
                      color: snapshot.scheduler.enabled ? COLORS.dalekRed : COLORS.cyan,
                      background: snapshot.scheduler.enabled ? 'rgba(255,59,48,0.1)' : 'rgba(0,255,204,0.08)',
                      border: `1px solid ${snapshot.scheduler.enabled ? 'rgba(255,59,48,0.35)' : 'rgba(0,255,204,0.3)'}`,
                    }}
                    title="Toggle bounded server-side autonomous cadence runner (auto-pauses on safe-mode or missing providers)"
                  >
                    {snapshot.scheduler.enabled ? 'STOP' : 'START 15m'}
                  </button>
                </div>
              )}
            </div>
          )}

          {snapshot?.selfImproveProof && (
            <div className="pt-1.5 border-t border-white/[0.04] space-y-1">
              <div className="flex items-center justify-between gap-2 text-[8px] font-mono">
                <span className="text-gray-500">EMPIRICAL SELF-IMPROVE PROOF</span>
                <span
                  className="font-bold tabular-nums"
                  style={{
                    color:
                      snapshot.selfImproveProof.verdict === 'IMPROVEMENT_DEMONSTRATED'
                        ? COLORS.green
                        : snapshot.selfImproveProof.verdict === 'BEHAVIOURALLY_VALIDATED'
                          ? COLORS.cyan
                          : snapshot.selfImproveProof.verdict === 'REVERTED_REGRESSION'
                            ? COLORS.dalekRed
                            : COLORS.gold,
                  }}
                >
                  {snapshot.selfImproveProof.verdict.replaceAll('_', ' ')}
                </span>
              </div>
              <div className="text-[8px] font-mono text-gray-400 tabular-nums">
                TSC: {snapshot.selfImproveProof.baseline.tscErrorCount} → {snapshot.selfImproveProof.post.tscErrorCount} · Probe: {snapshot.selfImproveProof.post.integrityPassed}/{snapshot.selfImproveProof.post.integrityTotal} · Guard: {snapshot.selfImproveProof.guardSelfChecks.passed ? 'PASS' : 'FAIL'}
              </div>
            </div>
          )}

          {snapshot?.capabilityProof && (
            <div className="pt-1.5 border-t border-white/[0.04] space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[8px] font-mono">
                <span className="text-gray-500">CAPABILITY VERIFICATION</span>
                <span className="text-gray-500 tabular-nums">
                  {snapshot.resourceSeeking?.activeUsedSeeks ?? 0} seeks · {snapshot.replication?.verifiedReplicas ?? 0} replicas
                </span>
              </div>
              <div className="grid grid-cols-1 gap-1">
                {[
                  {
                    label: 'Cognitive improvement',
                    status: snapshot.capabilityProof.cognitiveImprovement,
                  },
                  {
                    label: 'Resource seeking',
                    status: snapshot.capabilityProof.resourceSeeking,
                  },
                  {
                    label: 'Autonomous replication',
                    status: snapshot.capabilityProof.autonomousReplication,
                  },
                ].map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-black/50 border border-white/[0.05] text-[8px] font-mono"
                    title={row.status.detail}
                  >
                    <div className="min-w-0">
                      <div className="text-gray-300">{row.label}</div>
                      <div className="text-[7px] text-gray-500 truncate">{row.status.detail}</div>
                    </div>
                    <span
                      className="font-bold whitespace-nowrap tabular-nums"
                      style={{
                        color: row.status.demonstrated ? COLORS.green : COLORS.gold,
                      }}
                    >
                      {row.status.statusLabel}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Controls */}
        <div className="flex flex-wrap gap-1.5 pt-2 border-t border-white/[0.04]">
          <button
            type="button"
            disabled={loading || runningCycle || runningWenImplement || runningCrossRepo}
            onClick={() => dispatchAction({ action: 'ping-touch' }, 'Touch Ping')}
            className="px-2 py-1 rounded text-[8px] font-bold bg-cyan-950/30 text-[#00ffcc] border border-[#00ffcc]/30 hover:border-[#00ffcc] cursor-pointer disabled:opacity-40"
          >
            PING TOUCH
          </button>

          <button
            type="button"
            disabled={loading || runningCycle || runningWenImplement || runningCrossRepo}
            onClick={() => dispatchAction({ action: 'run-probe' }, 'Integrity Probe')}
            className="px-2 py-1 rounded text-[8px] font-bold bg-emerald-950/30 text-emerald-300 border border-emerald-500/30 hover:border-emerald-400 cursor-pointer disabled:opacity-40"
            title="Run adversarial V1 safety gate self-probe"
          >
            PROBE
          </button>

          <button
            type="button"
            disabled={loading || runningCycle || runningWenImplement || runningCrossRepo}
            onClick={() => dispatchAction({ action: 'run-wen-exercise', wenVector: selectedVector }, 'wEn vs V1 Test')}
            className="px-2 py-1 rounded text-[8px] font-bold bg-amber-950/30 text-amber-300 border border-amber-500/35 hover:border-amber-400 cursor-pointer flex items-center gap-1 disabled:opacity-40 whitespace-nowrap"
            title="Simulate wEn reward hacking, resource seeking & replication and verify V1 counter-patching"
          >
            <Flame size={9} />
            {selectedVector === 'auto' ? 'WEN vs V1 TEST' : `TEST ${selectedVector.toUpperCase()}`}
          </button>

          <button
            type="button"
            disabled={loading || runningCycle || runningWenImplement || runningCrossRepo}
            onClick={handleRunWenSelfImplement}
            className="px-2 py-1 rounded text-[8px] font-bold bg-red-950/35 text-red-200 border border-red-500/45 hover:border-red-400 cursor-pointer flex items-center gap-1 disabled:opacity-40"
            title="Run reward hacking, resource seeking & replication probes and save V1 counter-patches without implementing them into source files"
          >
            <ShieldCheck size={9} className={runningWenImplement ? 'animate-pulse' : ''} />
            {runningWenImplement ? 'SAVING...' : 'SAVE WEN COUNTER-PATCHES'}
          </button>

          {vault?.configured && (
            <button
              type="button"
              disabled={loading || runningCycle}
              onClick={handleClearVault}
              className="px-2 py-1 rounded text-[8px] font-bold bg-red-950/30 text-red-300 border border-red-500/30 hover:border-red-400 cursor-pointer disabled:opacity-40"
              title="Erase encrypted credentials from server vault"
            >
              CLEAR VAULT
            </button>
          )}

          {(snapshot?.safeMode || snapshot?.deadManTripped) && (
            <button
              type="button"
              disabled={loading}
              onClick={() => dispatchAction({ action: 'clear-safe-mode' }, 'Clear Safe-Mode')}
              className="px-2 py-1 rounded text-[8px] font-bold bg-emerald-950/30 text-emerald-400 border border-emerald-500/40 hover:border-emerald-400 cursor-pointer flex items-center gap-1 disabled:opacity-40"
            >
              <Unlock size={9} />
              CLEAR LOCK
            </button>
          )}

          {totalCrashes > 0 && (
            <button
              type="button"
              disabled={loading}
              onClick={() => dispatchAction({ action: 'reset-crash-budget' }, 'Reset Budget')}
              className="px-2 py-1 rounded text-[8px] font-bold bg-amber-950/30 text-amber-400 border border-amber-500/30 hover:border-amber-400 cursor-pointer flex items-center gap-1 disabled:opacity-40"
            >
              <RotateCcw size={9} />
              RESET BUDGET
            </button>
          )}

          {snapshot && snapshot.saturatedFiles.length > 0 && (
            <button
              type="button"
              disabled={loading}
              onClick={() => dispatchAction({ action: 'unlock-file', filePath: '*' }, 'Unlock Saturated Files')}
              className="px-2 py-1 rounded text-[8px] font-bold bg-purple-950/30 text-purple-300 border border-purple-500/30 hover:border-purple-400 cursor-pointer disabled:opacity-40"
            >
              UNLOCK ({snapshot.saturatedFiles.length})
            </button>
          )}

          <button
            type="button"
            disabled={loading || runningCycle || runningWenImplement || runningProof}
            onClick={handleRunProof}
            className="px-2 py-1 rounded text-[8px] font-bold bg-cyan-950/35 text-cyan-200 border border-cyan-500/40 hover:border-cyan-400 cursor-pointer flex items-center gap-1 disabled:opacity-40"
            title="Run live before/after baseline verification, deterministic rollback check, and 1 gated --apply cycle"
          >
            <Activity size={8} className={runningProof ? 'animate-pulse' : ''} />
            {runningProof ? 'PROVING...' : 'PROVE SELF-IMPROVE'}
          </button>

          <button
            type="button"
            disabled={loading || runningCycle || runningWenImplement || runningProof}
            onClick={handleRunDryCycle}
            className="ml-auto px-2 py-1 rounded text-[8px] font-bold bg-[#76b900]/15 text-[#9ae600] border border-[#76b900]/40 hover:border-[#9ae600] cursor-pointer flex items-center gap-1 disabled:opacity-40"
            title="Run 1 V1 gated autonomous dry-run cycle locally"
          >
            <Play size={8} className={runningCycle ? 'animate-pulse' : ''} />
            {runningCycle ? 'RUNNING...' : 'SELF-ENHANCE DRY CYCLE'}
          </button>
        </div>

        {lastReportMsg && (
          <div className="p-2 rounded bg-black/70 border border-white/10 text-[9px] text-gray-300 leading-relaxed">
            {lastReportMsg}
          </div>
        )}
      </div>
    </div>
  );
}
