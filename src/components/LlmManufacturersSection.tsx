'use client';

import { useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, ShieldAlert } from 'lucide-react';
import {
  EXTRA_LLM_PROVIDER_SPECS,
  getProviderSpec,
  type LlmProviderId,
} from '@/lib/llm-providers-registry';
import type { ConnectionStatusValue, SystemState } from '@/lib/types';

interface LlmManufacturersSectionProps {
  systemState: SystemState;
  setSystemState: React.Dispatch<React.SetStateAction<SystemState>>;
  onStatusLog?: (message: string, isError?: boolean) => void;
  compact?: boolean;
}

export default function LlmManufacturersSection({
  systemState,
  setSystemState,
  onStatusLog,
  compact = false,
}: LlmManufacturersSectionProps) {
  const [selectedId, setSelectedId] = useState<LlmProviderId>('openai');
  const [customBaseUrl, setCustomBaseUrl] = useState<string>(systemState.apiKeys.customBaseUrl || '');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const spec = getProviderSpec(selectedId);
  const currentKey = systemState.apiKeys.providerKeys?.[selectedId] || '';
  const currentModel = systemState.apiKeys.providerModels?.[selectedId] ?? spec.defaultModel;
  const providerStatus: ConnectionStatusValue = systemState.connectionStatus.providers?.[selectedId] || 'idle';
  const isPrimary = systemState.apiKeys.primaryProvider === selectedId;

  const connectedList = EXTRA_LLM_PROVIDER_SPECS.filter(
    (p) => systemState.connectionStatus.providers?.[p.id] === 'connected'
  );

  const updateProviderField = (field: 'key' | 'model', value: string) => {
    setFeedback(null);
    setSystemState((prev) => ({
      ...prev,
      apiKeys: {
        ...prev.apiKeys,
        ...(field === 'key'
          ? { providerKeys: { ...(prev.apiKeys.providerKeys || {}), [selectedId]: value } }
          : { providerModels: { ...(prev.apiKeys.providerModels || {}), [selectedId]: value } }),
      },
    }));
  };

  const togglePrimary = async () => {
    const nextPrimary: LlmProviderId | undefined = isPrimary ? undefined : selectedId;
    setSystemState((prev) => ({
      ...prev,
      apiKeys: { ...prev.apiKeys, primaryProvider: nextPrimary },
    }));
    try {
      await fetch('/api/vault', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          secrets: {
            primaryProvider: nextPrimary || 'nvidia',
          },
        }),
      });
      setFeedback({
        ok: true,
        text: nextPrimary
          ? `${spec.label} set as primary LLM engine (failover remains active).`
          : 'Primary engine reset to automatic failover order (NVIDIA → Gemini → others).',
      });
    } catch {
      // Non-blocking UI feedback
    }
  };

  const handleTestAndSave = async () => {
    setTesting(true);
    setFeedback(null);
    setSystemState((prev) => ({
      ...prev,
      connectionStatus: {
        ...prev.connectionStatus,
        providers: { ...(prev.connectionStatus.providers || {}), [selectedId]: 'testing' },
      },
    }));

    try {
      const res = await fetch('/api/setup/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: selectedId,
          key: currentKey.trim(),
          model: currentModel.trim() || undefined,
          baseUrl: selectedId === 'custom' ? customBaseUrl.trim() : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      const ok = Boolean(res.ok && data?.success);
      const msg =
        typeof data?.message === 'string' && data.message.trim()
          ? data.message.trim()
          : ok
            ? `${spec.label} connected.`
            : `${spec.label} connection failed.`;

      setSystemState((prev) => ({
        ...prev,
        connectionStatus: {
          ...prev.connectionStatus,
          providers: {
            ...(prev.connectionStatus.providers || {}),
            [selectedId]: ok ? 'connected' : 'error',
          },
        },
        apiKeys: {
          ...prev.apiKeys,
          ...(selectedId === 'custom' && customBaseUrl.trim()
            ? { customBaseUrl: customBaseUrl.trim() }
            : {}),
          ...(ok && !prev.apiKeys.primaryProvider ? { primaryProvider: selectedId } : {}),
        },
      }));

      if (ok) {
        const secrets: Record<string, unknown> = {
          providerModels: { [selectedId]: currentModel.trim() || spec.defaultModel },
        };
        if (currentKey.trim()) {
          secrets.providerKeys = { [selectedId]: currentKey.trim() };
        }
        if (selectedId === 'custom' && customBaseUrl.trim()) {
          secrets.customBaseUrl = customBaseUrl.trim();
        }
        if (!systemState.apiKeys.primaryProvider) {
          secrets.primaryProvider = selectedId;
        }
        await fetch('/api/vault', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'save', secrets }),
        }).catch(() => {});
      }

      setFeedback({ ok, text: msg });
      onStatusLog?.(msg, !ok);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error testing provider.';
      setSystemState((prev) => ({
        ...prev,
        connectionStatus: {
          ...prev.connectionStatus,
          providers: { ...(prev.connectionStatus.providers || {}), [selectedId]: 'error' },
        },
      }));
      setFeedback({ ok: false, text: msg });
      onStatusLog?.(msg, true);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      className={`rounded border border-cyan-500/20 bg-[#04080a] ${compact ? 'p-2.5 space-y-2' : 'p-3 space-y-2.5'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="text-[9px] tracking-wider text-cyan-300 font-sans uppercase font-bold flex items-center gap-1.5">
          <KeyRound size={11} className="text-cyan-400" />
          <span>OTHER LLM MANUFACTURERS (MULTI-PROVIDER)</span>
        </label>
        <div className="flex items-center gap-1.5 text-[8px] font-mono">
          {connectedList.length > 0 && (
            <span className="text-emerald-400">
              {connectedList.length} ACTIVE ({connectedList.map((p) => p.shortLabel).join(', ')})
            </span>
          )}
          {providerStatus === 'connected' && (
            <button
              type="button"
              onClick={togglePrimary}
              className="px-1.5 py-0.5 rounded border text-[7.5px] font-bold tracking-wider cursor-pointer transition-colors"
              style={{
                color: isPrimary ? '#00ffcc' : '#94a3b8',
                borderColor: isPrimary ? 'rgba(0,255,204,0.45)' : 'rgba(255,255,255,0.12)',
                background: isPrimary ? 'rgba(0,255,204,0.12)' : 'transparent',
              }}
              title="Prefer this manufacturer before automatic fallback"
            >
              {isPrimary ? 'PRIMARY ★' : 'SET PRIMARY'}
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <select
          aria-label="Select LLM manufacturer"
          value={selectedId}
          onChange={(e) => {
            setSelectedId(e.target.value as LlmProviderId);
            setFeedback(null);
          }}
          className="px-2.5 py-1.5 text-[11px] text-cyan-100 bg-[#05090d] border border-white/10 rounded font-mono focus:border-cyan-400/60 focus:outline-none cursor-pointer"
        >
          {EXTRA_LLM_PROVIDER_SPECS.map((p) => {
            const st = systemState.connectionStatus.providers?.[p.id];
            return (
              <option key={p.id} value={p.id}>
                {p.label}
                {st === 'connected' ? ' ✓' : ''}
              </option>
            );
          })}
        </select>

        <div className="flex gap-1.5">
          <input
            type="text"
            list={`llm-models-${selectedId}`}
            placeholder={spec.defaultModel || 'model-id'}
            value={currentModel}
            onChange={(e) => updateProviderField('model', e.target.value)}
            className="flex-1 min-w-0 px-2.5 py-1.5 text-[10px] text-gray-200 bg-[#05090d] border border-white/10 rounded font-mono focus:border-cyan-400/60 focus:outline-none"
          />
          {spec.models.length > 0 && (
            <datalist id={`llm-models-${selectedId}`}>
              {spec.models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          )}
        </div>
      </div>

      {selectedId === 'custom' && (
        <input
          type="url"
          placeholder="https://your-endpoint.example.com/v1"
          value={customBaseUrl}
          onChange={(e) => {
            setCustomBaseUrl(e.target.value);
            setFeedback(null);
          }}
          className="w-full px-2.5 py-1.5 text-[11px] text-gray-200 bg-[#05090d] border border-white/10 rounded font-mono focus:border-cyan-400/60 focus:outline-none"
        />
      )}

      <div className="flex items-center gap-1.5">
        <input
          type="password"
          placeholder={
            providerStatus === 'connected'
              ? `${spec.label} key stored in server vault (paste to replace)`
              : spec.keyPlaceholder
          }
          value={currentKey}
          onChange={(e) => updateProviderField('key', e.target.value)}
          className="flex-1 min-w-0 px-2.5 py-1.5 text-xs text-gray-200 bg-[#05090d] border border-white/10 rounded font-mono focus:border-cyan-400/60 focus:outline-none"
        />
        <button
          type="button"
          onClick={handleTestAndSave}
          disabled={testing || (!currentKey.trim() && providerStatus !== 'connected')}
          className="px-2.5 py-1.5 rounded text-[9px] font-bold font-mono bg-cyan-500/15 text-cyan-300 border border-cyan-500/40 hover:border-cyan-300 cursor-pointer disabled:opacity-40 whitespace-nowrap flex items-center gap-1"
        >
          {testing ? (
            <>
              <Loader2 size={10} className="animate-spin" />
              <span>...</span>
            </>
          ) : (
            <span>{providerStatus === 'connected' ? 'RE-TEST' : 'TEST & SAVE'}</span>
          )}
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[8px] font-mono text-gray-500">
        <span>
          Keys sealed in server AES-256-GCM vault · Auto-failover across all active providers.
        </span>
        {spec.notes && <span className="text-gray-400">{spec.notes}</span>}
      </div>

      {feedback && (
        <div
          className={`flex items-start gap-1.5 px-2 py-1.5 rounded text-[9.5px] font-mono border ${
            feedback.ok
              ? 'text-emerald-300 bg-emerald-950/25 border-emerald-500/30'
              : 'text-red-300 bg-red-950/25 border-red-500/30'
          }`}
        >
          {feedback.ok ? (
            <CheckCircle2 size={12} className="shrink-0 mt-0.5 text-emerald-400" />
          ) : (
            <ShieldAlert size={12} className="shrink-0 mt-0.5 text-red-400" />
          )}
          <span className="leading-snug">{feedback.text}</span>
        </div>
      )}
    </div>
  );
}
