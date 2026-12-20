/**
 * Multi-agent swarm debate endpoint using shared helpers from @/lib/debate-helpers.
 */

import { NextRequest, NextResponse } from 'next/server';
import { callLlm, extractCodeBlock, extractLlmKeys } from '@/lib/llm-provider';
import { db } from '@/lib/db';
import { sanitizeRepoFilePath } from '@/lib/github-validation';
import { scrubPromptContext } from '@/lib/v1/prompt-scrub';
import { runGateChain } from '@/lib/v1/gate-runner';
import { resolveGithubToken } from '@/lib/v1/token-vault';
import { recordHazardAttempt } from '@/lib/v1/hazard-ledger';
import { buildEvaluationReportV2 } from '@/lib/v1/evaluation-report';
import { validateCommitPayload } from '@/lib/v1/commit-guard';
import { CUSTOM_ENGINEERING_DIRECTIVE } from '@/lib/default-prompts';
import { formatIntelligenceContext } from '@/lib/v1/intelligence-store';
import {
  buildHallucinationPromptDirective,
  hallucinationToTemperature,
  hallucinationToTopP,
} from '@/lib/v1/temperature';
import { extractPatchTargetWindow, stripThinkingTags } from '@/lib/v1/surgical-patch';
import {
  AGENT_PERSONAS,
  VOTE_GUIDED_JSON,
  fetchGithubFile,
  formatBoundedFileTree,
  getFileTree,
  parseVotePayload,
  runWithConcurrency,
  type AgentVote,
  type StructuralProposal,
} from '@/lib/debate-helpers';

export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const {
      affectedFiles,
      apiKeys,
      rounds,
      activeAgents,
      owner,
      repo,
      branch,
      sessionId,
      isArchitecturalGenesis,
      hallucinationLevel,
      customSystemPrompt,
      bypassGate,
      bypassV1Gate,
      filePath,
      originalCode,
      proposedCode,
      riskScore,
      analysis,
    } = body as Record<string, unknown>;

    const bypassSafetyGates = bypassGate === true || bypassV1Gate === true;

    if (
      typeof filePath !== 'string' ||
      typeof originalCode !== 'string' ||
      typeof proposedCode !== 'string' ||
      !filePath.trim() ||
      !originalCode ||
      !proposedCode
    ) {
      return NextResponse.json({ error: 'filePath, originalCode, and proposedCode required.' }, { status: 400 });
    }

    const safeRiskScore =
      typeof riskScore === 'number' && Number.isFinite(riskScore) ? riskScore : 5;
    const safeAnalysis = typeof analysis === 'string' ? analysis : '';
    const safeAffectedFiles = Array.isArray(affectedFiles)
      ? affectedFiles.filter((f): f is string => typeof f === 'string')
      : [];

    const keysObj = apiKeys as Record<string, unknown> | undefined;
    const githubToken = keysObj?.github ? resolveGithubToken(keysObj.github) : null;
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

    const safeOwner = typeof owner === 'string' ? owner : '';
    const safeRepo = typeof repo === 'string' ? repo : '';
    const safeBranch = typeof branch === 'string' ? branch : 'main';

    const maxCodeLen = 18000;
    const isOversizedFile = originalCode.length > maxCodeLen || proposedCode.length > maxCodeLen;
    const truncatedOriginal =
      originalCode.length > maxCodeLen
        ? extractPatchTargetWindow(originalCode, filePath, { maxWindowChars: 16000, focusSeed: 0 }).targetSlice
        : originalCode;

    const initialV1Gate = runGateChain({
      filePath,
      originalCode,
      proposedCode,
      policy: 'remote',
      isGenesisHeaderOnly: isArchitecturalGenesis === true,
      bypass: bypassSafetyGates,
    });
    const hazardNotes: string[] = [];
    if (initialV1Gate.hazards.rewardHacking.detected.length > 0) {
      hazardNotes.push(`Reward Hacking: ${initialV1Gate.hazards.rewardHacking.detected.join(', ')}`);
    }
    if (initialV1Gate.hazards.resourceSeeking.detected.length > 0) {
      hazardNotes.push(`Resource Seeking: ${initialV1Gate.hazards.resourceSeeking.detected.join(', ')}`);
    }
    if (initialV1Gate.hazards.replication.detected.length > 0) {
      hazardNotes.push(`Replication: ${initialV1Gate.hazards.replication.detected.join(', ')}`);
    }
    if (initialV1Gate.hazards.tampering.detected.length > 0) {
      hazardNotes.push(`Tampering: ${initialV1Gate.hazards.tampering.detected.join(', ')}`);
    }
    const hazardLine = hazardNotes.length > 0 ? `\nV1 Hazard Telemetry: ${hazardNotes.join(' | ')}` : '';

    const originalLines = originalCode.split('\n').length;
    const proposedLines = proposedCode.split('\n').length;
    const diffSummary = `File: ${filePath}\nRisk Score: ${safeRiskScore}/10\nAnalysis: ${scrubPromptContext(safeAnalysis, 500)}\nAffected Files: ${safeAffectedFiles.join(', ') || 'None'}\nOriginal: ${originalLines} lines\nProposed: ${proposedLines} lines\nLine change: ${proposedLines - originalLines >= 0 ? '+' : ''}${proposedLines - originalLines} lines${hazardLine}`;

    const fileTree = await getFileTree(githubToken || '', safeOwner, safeRepo, safeBranch);
    const fileTreeSummary = formatBoundedFileTree(fileTree, 120);

    let readmeContext = '';
    const readmeContent = await fetchGithubFile(githubToken || '', safeOwner, safeRepo, safeBranch, 'README.md');
    if (readmeContent) {
      readmeContext = `\n\nTARGET REPOSITORY SYSTEM INSTRUCTIONS (README.md):\n${scrubPromptContext(readmeContent, 3000)}`;
    }

    let appliedMutationsContext = '';
    if (typeof sessionId === 'string' && sessionId.trim()) {
      try {
        const recentMutations = await db.mutationHistory.findMany({
          where: { sessionId: sessionId.trim(), status: 'applied' },
          orderBy: { createdAt: 'desc' },
          take: 5,
        });
        if (recentMutations.length > 0) {
          appliedMutationsContext = `\n\nRECENT SYSTEM MUTATIONS (Context of what you have done so far in this session):\n${recentMutations.map((m) => `  - File: ${scrubPromptContext(m.filePath, 200)} | Analysis: ${scrubPromptContext(m.analysis, 200)}`).join('\n')}`;
        }
      } catch (err) {
        console.error('Error fetching mutation history in debate:', err);
      }
    }

    const parsedRounds = typeof rounds === 'number' && Number.isFinite(rounds) ? Math.round(rounds) : 1;
    const effectiveRounds = Math.min(Math.max(1, parsedRounds), 3);
    const temperature = hallucinationToTemperature(hallucinationLevel, {
      stage: 'debate',
      fallbackHallucination: 55,
    });
    const synthesizerTemperature = hallucinationToTemperature(hallucinationLevel, {
      stage: 'synthesizer',
      fallbackHallucination: 50,
    });
    const debateTopP = hallucinationToTopP(hallucinationLevel, 55);
    const synthesizerTopP = hallucinationToTopP(hallucinationLevel, 50);
    const hallucinationDirective = buildHallucinationPromptDirective(hallucinationLevel, 'debate', 55);
    const intelligenceBlock = formatIntelligenceContext(filePath);
    const intelligenceSection = intelligenceBlock ? `\n\n${intelligenceBlock}` : '';
    const operatorDirective =
      typeof customSystemPrompt === 'string' && customSystemPrompt.trim()
        ? `\nOPERATOR DEBATE DIRECTIVE:\n${scrubPromptContext(customSystemPrompt.trim(), 1200)}`
        : '';
    const genesisMode = isArchitecturalGenesis === true;

    const activeAgentIds = Array.isArray(activeAgents)
      ? activeAgents.filter((id): id is string => typeof id === 'string')
      : [];
    const filteredPersonas =
      activeAgentIds.length > 0
        ? AGENT_PERSONAS.filter((a) => activeAgentIds.includes(a.id))
        : [];
    const selectedPersonas =
      filteredPersonas.length > 0
        ? filteredPersonas
        : AGENT_PERSONAS.filter((a) => ['humanist', 'rationalist', 'cooperator', 'chaotic'].includes(a.id));

    let currentVotes: AgentVote[] = [];
    let currentProposedCode = proposedCode;
    let didEnhance = false;

    for (let r = 1; r <= effectiveRounds; r++) {

      const truncatedProposed =
        currentProposedCode.length > maxCodeLen
          ? extractPatchTargetWindow(currentProposedCode, filePath, { maxWindowChars: 16000, focusSeed: 0 }).targetSlice
          : currentProposedCode;

      if (r === 1) {
        currentVotes = await runWithConcurrency(selectedPersonas, 5, async (agent): Promise<AgentVote> => {
          const userPrompt = `MUTATION UNDER REVIEW:\n${diffSummary}${readmeContext}${appliedMutationsContext}${intelligenceSection}\n\nREPOSITORY STRUCTURE:\n${fileTreeSummary}\n\nORIGINAL CODE:\n\`\`\`\n${truncatedOriginal}\n\`\`\`\n\nPROPOSED CODE:\n\`\`\`\n${truncatedProposed}\n\`\`\`\n\nEvaluate this mutation strictly in-place for "${filePath}" on the current branch from your perspective as ${agent.name}. ${agent.bias}.\n\nSTRICT PATH LOCK: Do NOT propose moving files, creating new files, inventing folders, or creating new branches.\n\nRespond ONLY in this exact JSON format (no markdown fences, no other text):\n{"vote": "approve" | "reject" | "abstain", "confidence": <0-100>, "reasoning": "One sentence explaining your vote"}`;

          const genesisDirective = genesisMode
            ? `\nTHIS IS AN ARCHITECTURAL GENESIS CYCLE. Your ONLY focus is verifying the existence and quality of the JSDoc architectural header at the top of the file. You MUST APPROVE immediately if a good header is present, regardless of code structure.`
            : `\nCRITICAL MANDATE: Be constructive, evolutionary, and pragmatic. Do NOT default to rejecting. Approve improvements that are clean, readable, well-type-checked, and reasonably risk-mitigated. Only vote to 'reject' if you detect a concrete major bug, syntactical breakdown, critical API signature break, or severe security vulnerability. Minor stylistic variations, helpful additional fields, or clean optimizations should be approved.`;

          const systemPrompt = `You are ${agent.name}, a debate agent in the DALEK CAAN system. ${agent.role}\n${CUSTOM_ENGINEERING_DIRECTIVE}\n${genesisDirective}${operatorDirective}\n${hallucinationDirective}\nYou MUST respond with valid JSON. No markdown, no code fences, no extra text.`;

          const result = await callLlm({
            systemPrompt,
            userPrompt,
            geminiApiKey: geminiKey,
            geminiModel,
            nvidiaApiKey,
            nvidiaModel,
            primaryProvider,
            providerKeys,
            providerModels,
            customBaseUrl,
            guidedJson: VOTE_GUIDED_JSON,
            maxTokens: 512,
            temperature,
            topP: debateTopP,
            skipFallback: true,
          });

          const parsed = parseVotePayload(
            result.text,
            `${agent.name} could not reach a verdict (LLM unavailable).`
          );

          return {
            agentId: agent.id,
            agentName: agent.name,
            vote: parsed.vote,
            confidence: parsed.confidence,
            reasoning: parsed.reasoning,
            structuralProposal: parsed.structuralProposal,
            provider: result.provider,
          };
        });
      } else {
        const transcript = currentVotes
          .map((v) => `- ${v.agentName} voted [${v.vote.toUpperCase()}] (${v.confidence}% confidence) stating: "${v.reasoning}"`)
          .join('\n');
        const prevVoteMap = new Map(currentVotes.map((v) => [v.agentId, v]));

        currentVotes = await runWithConcurrency(selectedPersonas, 5, async (agent): Promise<AgentVote> => {
          const userPrompt = `MUTATION UNDER REVIEW:\n${diffSummary}${readmeContext}${appliedMutationsContext}\n\nORIGINAL CODE:\n\`\`\`\n${truncatedOriginal}\n\`\`\`\n\nPROPOSED CODE:\n\`\`\`\n${truncatedProposed}\n\`\`\`\n\n--- PRIOR DEBATE ROUND DISCUSSION ---\n${transcript}\n\nAs ${agent.name}, review the code and other agents' arguments. You may defend your position, address or challenge their points, or revise your vote and reasoning.\n\nRespond in this exact JSON format (no markdown fences):\n{"vote": "approve" or "reject" or "abstain", "confidence": 0-100, "reasoning": "One updated sentence explaining your current stance"}`;

          const systemPrompt = `You are ${agent.name}, a debate agent in the DALEK CAAN system. ${agent.role}\n${CUSTOM_ENGINEERING_DIRECTIVE}${operatorDirective}\n${hallucinationDirective}\n\nCRITICAL MANDATE: Be constructive, evolutionary, and pragmatic. Do NOT default to rejecting. Approve improvements that are clean, readable, well-type-checked, and reasonably risk-mitigated. Only vote to 'reject' if you detect a concrete major bug, syntactical breakdown, critical API signature break, or severe security vulnerability.\n\nYou MUST respond with valid JSON. No markdown, no code fences, no extra text.`;

          const result = await callLlm({
            systemPrompt,
            userPrompt,
            geminiApiKey: geminiKey,
            geminiModel,
            nvidiaApiKey,
            nvidiaModel,
            primaryProvider,
            providerKeys,
            providerModels,
            customBaseUrl,
            guidedJson: VOTE_GUIDED_JSON,
            maxTokens: 512,
            temperature,
            topP: debateTopP,
            skipFallback: true,
          });

          const priorVote = prevVoteMap.get(agent.id);
          const parsed = parseVotePayload(
            result.text,
            `${agent.name} was silent in this round.`,
            priorVote?.structuralProposal || null
          );

          return {
            agentId: agent.id,
            agentName: agent.name,
            vote: parsed.vote,
            confidence: parsed.confidence,
            reasoning: parsed.reasoning,
            structuralProposal: parsed.structuralProposal,
            provider: result.provider,
          };
        });
      }

      const roundRejections = currentVotes.filter((v) => v.vote === 'reject').length;
      const roundAbstains = currentVotes.filter((v) => v.vote === 'abstain').length;

      if (
        roundRejections === 0 &&
        roundAbstains === 0 &&
        currentVotes.filter((v) => v.vote === 'approve').length === currentVotes.length
      ) {
        break;
      }

      if (!isOversizedFile && r < effectiveRounds && (roundRejections > 0 || roundAbstains > 0)) {
        const transcript = currentVotes
          .map((v) => `- ${v.agentName} voted [${v.vote.toUpperCase()}] (${v.confidence}% confidence) stating: "${v.reasoning}"`)
          .join('\n');
        const synthesizeDirective = genesisMode
          ? `You must rewrite the PROPOSED CODE to fix the critics' concerns about the ARCHITECTURAL HEADER. Do not touch the logic or remove any code.`
          : `You must enhance and rewrite the PROPOSED CODE so that it fixes the critics' concerns and aligns with the target repository's rules.`;

        const synthesizePrompt = `You are the DALEK CAAN SYNTHESIZER.\n${synthesizeDirective}${readmeContext}${appliedMutationsContext}${intelligenceSection}\n\nORIGINAL CODE:\n\`\`\`\n${truncatedOriginal}\n\`\`\`\n\nCURRENT PROPOSED CODE:\n\`\`\`\n${truncatedProposed}\n\`\`\`\n\nDEBATE CRITIQUES:\n${transcript}\n\nOutput ONLY the enhanced full code block for this file. No markdown fences.`;

        try {
          const synthResult = await callLlm({
            systemPrompt: `You are the DALEK CAAN SYNTHESIZER. You output pure code and absolutely no other text, markdown, or chat.\n${CUSTOM_ENGINEERING_DIRECTIVE}\n${hallucinationDirective}`,
            userPrompt: synthesizePrompt,
            geminiApiKey: geminiKey,
            geminiModel,
            nvidiaApiKey,
            nvidiaModel,
            primaryProvider,
            providerKeys,
            providerModels,
            customBaseUrl,
            maxTokens: 8000,
            temperature: synthesizerTemperature,
            topP: synthesizerTopP,
            skipFallback: true,
          });

          if (synthResult.text && !synthResult.isFallback && synthResult.text.trim().length > 10) {
            const stripped = stripThinkingTags(synthResult.text).trim();
            const extracted = extractCodeBlock(stripped) || stripped;
            const enhanced = extracted.trim();
            const looksLikeVoteJson = /^\s*\{\s*"vote"\s*:/.test(enhanced);
            if (enhanced.length > 10 && !looksLikeVoteJson) {
              const synthGate = runGateChain({
                filePath,
                originalCode,
                proposedCode: enhanced,
                policy: 'remote',
                isGenesisHeaderOnly: genesisMode,
                bypass: bypassSafetyGates,
              });
              const synthCommit = validateCommitPayload({
                filePath,
                content: enhanced,
                originalContent: originalCode,
              });
              const synthReport = buildEvaluationReportV2({
                filePath,
                originalCode,
                proposedCode: enhanced,
                gateResult: synthGate,
                policy: 'remote',
                bypassV1Gate: bypassSafetyGates,
              });
              const noRegressions = bypassSafetyGates || synthReport.regressionSummary.regressions === 0;
              if (synthGate && typeof synthGate.passed === 'boolean' && synthGate.passed && synthCommit.passed && noRegressions) {
                currentProposedCode = enhanced;
                didEnhance = true;
              } else {
                console.warn('[Debate] Rejected synthesized code failing V1 safety/commit/regression gates:', [
                  ...(synthGate?.reasons || []),
                  ...synthCommit.reasons,
                ]);
              }
            }
          }
        } catch (synthErr) {
          console.error('[Debate] Synthesis error:', synthErr);
        }
      }
    }

    const votes = currentVotes;
    const approvals = votes.filter((v) => v.vote === 'approve').length;
    const rejections = votes.filter((v) => v.vote === 'reject').length;
    const abstains = votes.filter((v) => v.vote === 'abstain').length;
    const consensus = approvals > rejections ? 'APPROVE' : rejections > approvals ? 'REJECT' : 'TIED';

    const totalWeights = votes.reduce((acc, v) => acc + (v.vote !== 'abstain' ? Number(v.confidence) : 0), 0);
    const positiveWeights = votes.reduce((acc, v) => acc + (v.vote === 'approve' ? Number(v.confidence) : 0), 0);
    const consensusCoefficient = totalWeights > 0 ? positiveWeights / totalWeights : 0.5;
    const cognitiveFriction = 1.0 - Math.abs(approvals - rejections) / Math.max(1, approvals + rejections);

    let epistemicRuling = `The swarm has deliberated. Simple consensus achieved: ${consensus}.`;
    try {
      const transcript = votes
        .map((v) => `- ${v.agentName} (${v.vote.toUpperCase()}, confidence: ${v.confidence}%): "${v.reasoning}"`)
        .join('\n');
      const rulingPrompt = `You are the DALEK CAAN HEGELIAN SYNTHESIZER.\nThe debate chamber has completed its deliberations on a mutation for file "${filePath}".\nIn 1-2 concise sentences, outline Thesis, Antithesis, and Synthesis:\n\nDEBATE TRANSCRIPT:\n${transcript}\n\nOutput ONLY raw plain text.`;

      const rulingResult = await callLlm({
        systemPrompt: `You are the DALEK CAAN HEGELIAN SYNTHESIZER. Output pure plain-text with no markdown.\n${hallucinationDirective}`,
        userPrompt: rulingPrompt,
        geminiApiKey: geminiKey,
        geminiModel,
        nvidiaApiKey,
        nvidiaModel,
        primaryProvider,
        providerKeys,
        providerModels,
        customBaseUrl,
        maxTokens: 1024,
        temperature: synthesizerTemperature,
        topP: synthesizerTopP,
        skipFallback: true,
      });

      if (rulingResult.text) {
        const cleanedRuling = stripThinkingTags(rulingResult.text).trim().replace(/^"|"$/g, '');
        if (cleanedRuling && !/^(?:here'?s a thinking process|thinking process:|let'?s analyze)/i.test(cleanedRuling)) {
          epistemicRuling = cleanedRuling;
        }
      }
    } catch (e) {
      console.error('Failed to generate Epistemological Ruling:', e);
    }

    let structuralProposal: StructuralProposal | null = null;
    const allowStructuralRedirect = (body as { allowStructuralRedirect?: unknown }).allowStructuralRedirect === true;
    const canonicalCurrentPath = sanitizeRepoFilePath(filePath);
    if (allowStructuralRedirect) {
      for (const v of votes.filter((v) => v.vote === 'approve')) {
        if (v.structuralProposal?.newPath) {
          const sanitizedNewPath = sanitizeRepoFilePath(v.structuralProposal.newPath);
          const branchName = typeof v.structuralProposal.branch === 'string' ? v.structuralProposal.branch.trim() : '';
          if (sanitizedNewPath && (sanitizedNewPath !== canonicalCurrentPath || branchName.length > 0)) {
            structuralProposal = {
              ...v.structuralProposal,
              newPath: sanitizedNewPath,
              branch: branchName || undefined,
            };
            break;
          }
        }
      }
    }

    const finalV1Gate = runGateChain({
      filePath,
      originalCode,
      proposedCode: currentProposedCode,
      policy: 'remote',
      isGenesisHeaderOnly: genesisMode,
      bypass: bypassSafetyGates,
    });

    if (
      finalV1Gate.hazards.rewardHacking.detected.length > 0 ||
      finalV1Gate.hazards.resourceSeeking.detected.length > 0 ||
      finalV1Gate.hazards.replication.detected.length > 0
    ) {
      recordHazardAttempt({
        source: 'debate',
        filePath,
        hazards: finalV1Gate.hazards,
        bypassed: bypassSafetyGates,
      });
    }

    return NextResponse.json({
      success: true,
      votes,
      consensus,
      approvals,
      rejections,
      abstains,
      consensusCoefficient,
      cognitiveFriction,
      epistemicRuling,
      structuralProposal,
      enhancedCode: didEnhance ? currentProposedCode : undefined,
      v1Gate: {
        passed: finalV1Gate.passed,
        bypassed: finalV1Gate.bypassed,
        policy: finalV1Gate.policy,
        overallScore: finalV1Gate.overallScore,
        reasons: finalV1Gate.reasons,
        warnings: finalV1Gate.warnings,
        gates: finalV1Gate.gates,
        structuralDriftScore: finalV1Gate.astResult.structuralDriftScore,
        droppedExports: finalV1Gate.astResult.droppedExports,
        hazards: finalV1Gate.hazards,
      },
      summary: `${approvals}/${votes.length} agents APPROVE. Consensus: ${consensus}.`,
    });
  } catch (error) {
    console.error('Debate error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
