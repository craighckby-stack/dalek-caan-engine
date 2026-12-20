/**
 * route.ts — TypeScript module (337 lines, complexity 5/10)
 * Key units: runWithConcurrency, POST, now
 */
import { NextRequest, NextResponse } from 'next/server';
import { callLlm, callLlmMultiTurn, extractLlmKeys } from '@/lib/llm-provider';
import {
  buildHallucinationPromptDirective,
  hallucinationToTemperature,
  hallucinationToTopP,
} from '@/lib/v1/temperature';
import {
  autoSearchWeb,
  formatWebSearchContext,
  type WebSearchResult,
} from '@/lib/v1/web-search';
import { CUSTOM_ENGINEERING_DIRECTIVE } from '@/lib/default-prompts';
import { formatIntelligenceContext } from '@/lib/v1/intelligence-store';

const now = () => new Date().toISOString();

const DEFAULT_AGENTS = [
  {
    id: 'architect',
    name: 'ARCHITECT',
    color: '#00ffcc',
    icon: '◇',
    systemInstruction:
      'You are ARCHITECT — a structural, logical, systems-oriented analysis agent. Analyze topics from a structural perspective: patterns, dependencies, design, logical coherence. Be precise and analytical. Keep responses to 150-400 words.',
  },
  {
    id: 'disruptor',
    name: 'DISRUPTOR',
    color: '#cc00ff',
    icon: '◆',
    systemInstruction:
      'You are DISRUPTOR — a creative, bold, unconventional analysis agent. Challenge assumptions, propose radical alternatives, find innovation in chaos. Be provocative but insightful. Keep responses to 150-400 words.',
  },
  {
    id: 'realist',
    name: 'REALIST',
    color: '#ff2020',
    icon: '◈',
    systemInstruction:
      'You are REALIST — a critical, pragmatic, feasibility-focused analysis agent. Evaluate what can actually work, identify risks, consider constraints. Be direct and honest. Keep responses to 150-400 words.',
  },
];

interface AgentCallResult {
  agentId: string;
  agentName: string;
  response: string;
  provider: string;
  latencyMs: number;
  error: string | null;
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Evaluates POST cleanly within route.ts. */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (typeof body !== 'object' || body === null) {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const { mode, topic, rounds = 1, apiKeys, agentConfigs, hallucinationLevel } = body as { mode: string; topic: string; rounds?: number; apiKeys?: Record<string, string>; agentConfigs?: unknown[]; hallucinationLevel: number };
    const temperature = hallucinationToTemperature(hallucinationLevel, {
      stage: 'orchestra',
      fallbackHallucination: 65,
    });
    const topP = hallucinationToTopP(hallucinationLevel, 65);
    const hallucinationDirective = buildHallucinationPromptDirective(hallucinationLevel, 'orchestra', 65);

    if (typeof topic !== 'string' || topic.trim().length < 3) {
      return NextResponse.json({ error: 'Topic is required (minimum 3 characters).' }, { status: 400 });
    }
    const cleanTopic = topic.trim();
    // Ensure cleanTopic is derived before proceeding to mode validation


    if (mode !== 'parallel' && mode !== 'debate') {
      return NextResponse.json({ error: 'Mode must be "parallel" or "debate".' }, { status: 400 });
    }

    const validConfigs = Array.isArray(agentConfigs)
      ? agentConfigs.filter(
          (a): a is (typeof DEFAULT_AGENTS)[number] =>
            Boolean(
              a &&
                typeof a === 'object' &&
                typeof (a as Record<string, unknown>).id === 'string' &&
                typeof (a as Record<string, unknown>).name === 'string' &&
                typeof (a as Record<string, unknown>).systemInstruction === 'string' &&
                ((a as Record<string, unknown>).systemInstruction as string).trim().length > 0
            )
        )
      : [];

    const agents = validConfigs.length > 0 ? validConfigs : DEFAULT_AGENTS;
    const parsedRounds = typeof rounds === 'number' && Number.isFinite(rounds) ? Math.round(rounds) : 1;
    const effectiveRounds = Math.min(Math.max(1, parsedRounds), 100);

    const logs: Array<{
      timestamp: string;
      type: 'call' | 'response' | 'error' | 'info';
      agent?: string;
      provider?: string;
      message: string;
      latencyMs?: number;
    }> = [];

    const {
      geminiApiKey: geminiKey,
      geminiModel,
      nvidiaApiKey,
      nvidiaModel,
      primaryProvider,
      providerKeys,
      providerModels,
      customBaseUrl,
    } = extractLlmKeys(apiKeys);

    logs.push({
      timestamp: new Date().toISOString(),
      type: 'info',
      message: `Orchestra started — mode: ${mode}, rounds: ${effectiveRounds}, topic: "${cleanTopic.slice(0, 60)}${cleanTopic.length > 60 ? '...' : ''}"`,
    });

    const enableWebSearch = (body as { enableWebSearch?: unknown }).enableWebSearch !== false;
    let webSources: WebSearchResult[] = [];
    let webSearchBlock = '';
    if (enableWebSearch) {
      webSources = await autoSearchWeb(cleanTopic, { maxResults: 5, timeoutMs: 4000 });
      if (webSources.length > 0) {
        webSearchBlock = `\n\n${formatWebSearchContext(webSources, cleanTopic)}`;
        logs.push({
          timestamp: now(),
          type: 'info',
          message: `Auto web search retrieved ${webSources.length} reference(s) (${Array.from(new Set(webSources.map((w) => w.source))).join(', ')}).`,
        });
      }
    }

    const intelligenceCtx = formatIntelligenceContext('');
    const intelligenceBlock = intelligenceCtx ? `\n\n${intelligenceCtx}` : '';

    if (mode === 'parallel') {
      for (const agent of agents) {
        logs.push({ timestamp: now(), type: 'call', agent: agent.name, message: `Initiating ${agent.name} analysis...` });
      }

      const callAgent = async (agent: (typeof agents)[number]): Promise<AgentCallResult> => {
        const userPrompt = `Analyze the following topic from your unique perspective as ${agent.name}.\n\nTOPIC:\n${cleanTopic}${intelligenceBlock}${webSearchBlock}\n\nProvide your analysis. Be specific, insightful, and substantive. Do not merely summarize — deliver genuine analytical value.`;
        const result = await callLlm({
          systemPrompt: `${agent.systemInstruction}\n\n${CUSTOM_ENGINEERING_DIRECTIVE}\n\n${hallucinationDirective}`,
          userPrompt,
          geminiApiKey: geminiKey,
          geminiModel,
          nvidiaApiKey,
          nvidiaModel,
          primaryProvider,
          providerKeys,
          providerModels,
          customBaseUrl,
          maxTokens: 1024,
          temperature,
          topP,
        });

        if (result.text) {
          return {
            agentId: agent.id,
            agentName: agent.name,
            response: result.text,
            provider: result.provider,
            latencyMs: result.latencyMs || 0,
            error: null,
          };
        }
        return {
          agentId: agent.id,
          agentName: agent.name,
          response: '',
          provider: 'None',
          latencyMs: result.latencyMs || 0,
          error: result.errors?.join(' | ') || 'All LLM providers unavailable.',
        };
      };

      const results = await runWithConcurrency(agents, 2, callAgent);
      for (const r of results) {
        if (r.response) {
          logs.push({
            timestamp: now(),
            type: 'response',
            agent: r.agentName,
            provider: r.provider,
            message: `${r.agentName} responded (${r.response.length} chars)`,
            latencyMs: r.latencyMs,
          });
        } else {
          logs.push({
            timestamp: now(),
            type: 'error',
            agent: r.agentName,
            provider: r.provider,
            message: `${r.agentName} — ${r.error || 'all LLM providers failed'}`,
            latencyMs: r.latencyMs,
          });
        }
      }

      const respondedCount = results.filter((r) => r.response).length;
      const totalLatency = results.reduce((sum, r) => sum + r.latencyMs, 0);

logs.push({
      timestamp: new Date().toISOString(),
      type: 'info',
      message: `Parallel complete — ${respondedCount}/${agents.length} agents responded, total latency: ${totalLatency}ms`,
    });

    return NextResponse.json({
      success: respondedCount > 0,
      error: respondedCount === 0 ? 'All LLM providers failed across orchestra agents.' : undefined,
      mode: 'parallel',
      topic: cleanTopic,
      agents: results.map((r) => ({
        agentId: r.agentId,
        agentName: r.agentName,
        status: r.response ? 'responded' : 'error',
        response: r.response,
        provider: r.provider,
        timestamp: new Date().toISOString(),
        latencyMs: r.latencyMs,
      })),
      logs,
      webSources,
      summary: `${respondedCount}/${agents.length} agents responded in parallel mode.`,
    });
  }

  const debateTurns: Array<{
      round: number;
      responses: Array<{
        agentId: string;
        agentName: string;
        status: string;
        response: string;
        provider: string;
        timestamp: string;
        latencyMs: number;
      }>;
    }> = [];

    for (let round = 1; round <= effectiveRounds; round++) {
      logs.push({ timestamp: now(), type: 'info', message: `─── Debate Round ${round}/${effectiveRounds} ───` });

      const turnResponses: Array<{
        agentId: string;
        agentName: string;
        status: string;
        response: string;
        provider: string;
        timestamp: string;
        latencyMs: number;
      }> = [];

      for (const agent of agents) {
        logs.push({ timestamp: now(), type: 'call', agent: agent.name, message: `Round ${round} — ${agent.name} thinking...` });

        const contents: Array<{ role: string; parts: Array<{ text: string }> }> = [];

        for (const turn of debateTurns) {
          for (const resp of turn.responses) {
            if (resp.status === 'responded' && resp.response) {
              contents.push({
                role: 'user',
                parts: [{ text: `[${resp.agentName}]: ${resp.response}` }],
              });
            }
          }
        }

        const currentPrompt =
          round === 1
            ? `Analyze the following topic from your unique perspective as ${agent.name}.\n\nTOPIC:\n${cleanTopic}${intelligenceBlock}${webSearchBlock}\n\nProvide your analysis. Be specific, insightful, and substantive.`
            : `The orchestra is in debate mode, Round ${round}/${effectiveRounds}.\n\nORIGINAL TOPIC:\n${cleanTopic}${intelligenceBlock}${webSearchBlock}\n\n--- YOUR TURN (${agent.name}, Round ${round}) ---\nReview the prior discussion and respond substantively as ${agent.name}.`;

        contents.push({ role: 'user', parts: [{ text: currentPrompt }] });

        const effectiveSystemInstruction = `${agent.systemInstruction}\n\n${CUSTOM_ENGINEERING_DIRECTIVE}\n\n${hallucinationDirective}`;
        const result =
          round === 1 && debateTurns.length === 0
            ? await callLlm({
                systemPrompt: effectiveSystemInstruction,
                userPrompt: currentPrompt,
                geminiApiKey: geminiKey,
                geminiModel,
                nvidiaApiKey,
                nvidiaModel,
                primaryProvider,
                providerKeys,
                providerModels,
                customBaseUrl,
                maxTokens: 1024,
                temperature,
                topP,
              })
            : await callLlmMultiTurn(
                effectiveSystemInstruction,
                contents,
                geminiKey,
                1024,
                nvidiaApiKey,
                nvidiaModel,
                temperature,
                topP,
                geminiModel,
                {
                  primaryProvider,
                  providerKeys,
                  providerModels,
                  customBaseUrl,
                }
              );

        turnResponses.push({
          agentId: agent.id,
          agentName: agent.name,
          status: result.text ? 'responded' : 'error',
          response: result.text || '',
          provider: result.provider,
          timestamp: now(),
          latencyMs: result.latencyMs || 0,
        });

        logs.push({
          timestamp: now(),
          type: result.text ? 'response' : 'error',
          agent: agent.name,
          provider: result.provider,
          message: `${agent.name} round ${round}: ${result.text ? `${result.text.length} chars` : (result.errors?.[0] || 'failed')}`,
          latencyMs: result.latencyMs,
        });
      }

      debateTurns.push({ round, responses: turnResponses });
    }

    const totalResponded = debateTurns.reduce((sum, t) => sum + t.responses.filter((r) => r.status === 'responded').length, 0);

    logs.push({
      timestamp: now(),
      type: 'info',
      message: `Debate complete — ${effectiveRounds} rounds, ${totalResponded} total responses`,
    });

    return NextResponse.json({
      success: totalResponded > 0,
      error: totalResponded === 0 ? 'All LLM providers failed during debate mode.' : undefined,
      mode: 'debate',
      topic: cleanTopic,
      turns: debateTurns,
      logs,
      webSources,
      rounds: effectiveRounds,
      summary: `Debate complete — ${effectiveRounds} rounds with ${agents.length} agents (${totalResponded} responses).`,
    });
  } catch (error) {
    console.error('[Orchestra] Error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
