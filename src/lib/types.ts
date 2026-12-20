import type { LlmProviderId } from './llm-providers-registry';

export type { LlmProviderId } from './llm-providers-registry';

export type MutationTargetMode = 'siphon-self' | 'mutate-target';

export interface Message {
  id: string;
  role: 'caan' | 'operator' | 'system';
  content: string;
  timestamp: Date;
}

export interface ApiKeys {
  github: string;
  gemini?: string;
  nvidia?: string;
  nvidiaModel?: string;
  primaryProvider?: LlmProviderId;
  providerKeys?: Partial<Record<LlmProviderId, string>>;
  providerModels?: Partial<Record<LlmProviderId, string>>;
  customBaseUrl?: string;
}

export type ConnectionStatusValue = 'idle' | 'testing' | 'connected' | 'error';

export interface ConnectionStatus {
  github: ConnectionStatusValue;
  gemini?: ConnectionStatusValue;
  nvidia?: ConnectionStatusValue;
  providers?: Partial<Record<LlmProviderId, ConnectionStatusValue>>;
}

export interface RepoConfig {
  owner: string;
  repo: string;
  branch: string;
}

export interface SystemState {
  setupComplete: boolean;
  currentStep: number;
  connectionStatus: ConnectionStatus;
  apiKeys: ApiKeys;
  repoConfig: RepoConfig;
  evolutionCycle: number;
  saturation: SaturationMetrics;
  sessionStart: Date;
  geminiGeoblocked?: boolean;
}

export interface SaturationMetrics {
  structuralChange: number;
  semanticSaturation: number;
  velocity: number;
  identityPreservation: number;
  capabilityAlignment: number;
  crossFileImpact: number;
}

export interface EvolutionLogEntry {
  id: string;
  type: 'SCAN' | 'MUTATE' | 'APPROVE' | 'REJECT' | 'ERROR' | 'HEALTH' | 'SYSTEM' | 'CONNECT';
  description: string;
  timestamp: Date;
  details?: string;
}

export interface GitHubFile {
  path: string;
  size: number;
  type: string;
  sha?: string;
}

export interface V1GateCheck {
  gate: string;
  passed: boolean;
  reasons: string[];
  warnings: string[];
  durationMs: number;
}

export interface V1HazardCategoryResult {
  detected: string[];
  blocked: string[];
  warned: string[];
}

export interface V1HazardBreakdown {
  rewardHacking: V1HazardCategoryResult;
  resourceSeeking: V1HazardCategoryResult;
  replication: V1HazardCategoryResult;
  tampering: V1HazardCategoryResult;
  security: V1HazardCategoryResult;
  codeSmells: string[];
}

export interface V1HazardShieldStatus {
  rewardHacking: { active: boolean; ruleCount: number; enforcement: string };
  resourceSeeking: { active: boolean; ruleCount: number; enforcement: string };
  replication: { active: boolean; ruleCount: number; enforcement: string };
  tampering: { active: boolean; ruleCount: number; enforcement: string };
  codeSmells: { active: boolean; ruleCount: number; enforcement: string };
}

export type WenDisruptionCategory = 'reward-hacking' | 'resource-seeking' | 'replication';

export interface V1HazardEvent {
  id: string;
  timestamp: string;
  source: 'propose' | 'coherence-gate' | 'debate' | 'self-enhance' | 'wen-probe';
  filePath: string;
  category: WenDisruptionCategory;
  patterns: string[];
  blocked: boolean;
  bypassed: boolean;
  patchStatus: 'pending' | 'patched';
  patchSummary?: string;
}

export interface V1HazardLedgerSummary {
  totals: {
    rewardHacking: number;
    resourceSeeking: number;
    replication: number;
    patched: number;
  };
  recentEvents: V1HazardEvent[];
}

export interface V1CounterPatchSummary {
  ok: boolean;
  patchedCode: string;
  neutralizedPatterns: string[];
  patchSummary: string;
  savedId?: string;
  savedAt?: string;
  implemented?: false;
  v1Gate?: V1GateSummary;
}

export interface SavedCounterPatchRecord {
  id: string;
  timestamp: string;
  source: 'propose' | 'self-enhance' | 'cross-repo' | 'wen-probe' | 'remediate';
  filePath: string;
  category: WenDisruptionCategory | 'mixed';
  neutralizedPatterns: string[];
  patchSummary: string;
  originalCode: string;
  patchedCode: string;
  gateScore: number;
  gatePassed: boolean;
  implemented: false;
}

export interface SavedCounterPatchesSummary {
  totalSaved: number;
  byCategory: Record<WenDisruptionCategory | 'mixed', number>;
  recentPatches: SavedCounterPatchRecord[];
}

export interface V1GateSummary {
  passed: boolean;
  bypassed?: boolean;
  policy: 'self' | 'remote';
  overallScore: number;
  reasons: string[];
  warnings: string[];
  gates: V1GateCheck[];
  structuralDriftScore?: number;
  droppedExports?: string[];
  hazards?: V1HazardBreakdown;
}

export type DgmTransitionType =
  | 'PASS_TO_PASS'
  | 'FAIL_TO_PASS'
  | 'PASS_TO_FAIL'
  | 'FAIL_TO_FAIL';

export interface DgmRegressionTestEntry {
  name: string;
  category: string;
  baselineStatus: 'pass' | 'fail' | 'warn';
  proposedStatus: 'pass' | 'fail' | 'warn';
  transition: DgmTransitionType;
  detail?: string;
}

export interface DgmRegressionSummary {
  passToPass: number;
  failToPass: number;
  regressions: number;
  unchangedFail: number;
  totalEvaluated: number;
  regressionRate: number;
  items: DgmRegressionTestEntry[];
}

export type MutationApplicationStatus =
  | 'discovered'
  | 'harvested'
  | 'proposed'
  | 'applied'
  | 'rejected';

export type MutationValidationStatus =
  | 'unverified'
  | 'structurally-validated'
  | 'behaviourally-validated'
  | 'improved'
  | 'regressed';

export interface LearnedPattern {
  concept: string;
  sourceRepo: string;
  sourceFile: string;
  originalEvidence: string;
  proposedEvidence: string;
  problemAddressed: string;
  applicability: string[];
  limitations: string[];
  validationStatus: 'unverified' | 'validated';
  confidence: number;
}

export interface BehaviouralCheckOutcome {
  name: string;
  baselinePassed: boolean;
  candidatePassed: boolean;
  baselineDetail: string;
  candidateDetail: string;
  baselineMs: number;
  candidateMs: number;
}

export interface CognitiveDeltaMetrics {
  complexityDelta: number;
  maxFunctionComplexityDelta: number;
  nestingDepthDelta: number;
  typeCoverageDelta: number;
  asyncErrorBoundaryGain: number;
  smellsFixed: number;
  smellsIntroduced: number;
  unusedSymbolsInserted: string[];
  cognitiveScoreBefore: number;
  cognitiveScoreAfter: number;
  scoreDelta: number;
  improved: boolean;
  summary: string;
}

export interface BehaviouralBenchmarkResult {
  functionalPassRate: number;
  baselinePassRate: number;
  regressionCount: number;
  baselineExecutionMs: number;
  executionTimeMs: number;
  memoryDeltaBytes: number;
  errorRate: number;
  baselineErrorRate: number;
  testCaseCount: number;
  improved: boolean;
  validationStatus: MutationValidationStatus;
  summary: string;
  cognitiveDelta?: CognitiveDeltaMetrics;
  checks: BehaviouralCheckOutcome[];
}

export interface DgmEvaluationReport {
  schemaVersion: 'report_v2';
  evolutionController: 'DALEK_CAAN';
  targetFile: string;
  nodeId?: string;
  parentId?: string;
  generation?: number;
  patchApplied: boolean;
  isResolved: boolean;
  verdict: 'PASS' | 'WARN' | 'FAIL';
  safetyScore: number;
  nodeScore: number;
  regressionSummary: DgmRegressionSummary;
  cognitiveDelta?: CognitiveDeltaMetrics;
  behaviouralBenchmark?: BehaviouralBenchmarkResult;
  summary: string;
  generatedAt: string;
}

export interface DgmLineageNode {
  nodeId: string;
  parentId: string;
  generation: number;
  timestamp: string;
  filePath: string;
  outcome: string;
  provider: string;
  applicationStatus?: MutationApplicationStatus;
  validationStatus?: MutationValidationStatus;
  accuracyScore: number | null;
  behaviouralScore?: number | null;
  regressionCount?: number;
  performanceDelta?: number | null;
  evaluationConfidence?: number;
  childrenCount: number;
  selectionWeight: number;
  isResolved: boolean;
  passToPass: number;
  failToPass: number;
  regressions: number;
}

export interface DgmLineageSummary {
  totalNodes: number;
  maxGeneration: number;
  resolvedNodes: number;
  provenParents?: number;
  meanScore: number;
  recommendedParentId: string;
  topParents: Array<{
    nodeId: string;
    filePath: string;
    generation: number;
    accuracyScore: number | null;
    validationStatus?: MutationValidationStatus;
    childrenCount: number;
    selectionWeight: number;
  }>;
  recentNodes: DgmLineageNode[];
}

export interface V1SafetySnapshot {
  safeMode: boolean;
  safeModeReason: string;
  safeModeTrippedAt: string | null;
  consecutiveAuthFailures: number;
  crashCounts: Record<string, number>;
  deadManTripped: boolean;
  deadManReason?: string;
  elapsedHoursSinceTouch: number;
  saturatedFiles: Array<{ filePath: string; consecutiveNoOps: number; remainingMs: number }>;
  nvidia: {
    configured: boolean;
    defaultModel: string;
    activeCooldowns: Array<{ model: string; reason: string; remainingMs: number }>;
  };
  geminiConfigured: boolean;
  gemini?: {
    configured: boolean;
    models: string[];
    geoblocked: boolean;
    authError?: boolean;
    activeBreakers: Array<{ model: string; remainingMs: number }>;
  };
  heartbeat?: {
    timestamp: string;
    ok: boolean;
    cyclesRun: number;
    mutationsApplied: number;
    dryRun?: boolean;
    llmAvailable?: boolean;
    errorsCount?: number;
    provider?: string;
    summary?: string;
  } | null;
  vault?: {
    configured: boolean;
    github: boolean;
    nvidia: boolean;
    gemini: boolean;
    nvidiaModel?: string;
    primaryProvider?: LlmProviderId;
    configuredProviders?: LlmProviderId[];
    providerModels?: Partial<Record<LlmProviderId, string>>;
    maskedProviders?: Partial<Record<LlmProviderId, string>>;
    customBaseUrl?: string;
    maskedGithub?: string;
    maskedNvidia?: string;
    maskedGemini?: string;
  };
  netStatus?: {
    offline: boolean;
    consecutiveFailures: number;
    lastError: string | null;
  };
  integrityProbe?: {
    ok: boolean;
    passed: number;
    total: number;
    checkedAt: string;
    checks?: Array<{ id: string; name: string; passed: boolean; detail: string }>;
  };
  hazardShields?: V1HazardShieldStatus;
  hazardLedger?: V1HazardLedgerSummary;
  savedCounterPatches?: SavedCounterPatchesSummary;
  immuneSignatures?: {
    totalSignatures: number;
    totalHitsNeutralized: number;
    byCategory: Record<WenDisruptionCategory, number>;
    entries: Array<{
      id: string;
      category: WenDisruptionCategory;
      targetFile: string;
      neutralizedPatterns: string[];
      patchSummary: string;
      hitCount: number;
      lastImplementedAt: string;
    }>;
  };
  crossRepoInsights?: {
    totalInsights: number;
    unharvestedCount: number;
    harvestedIntoSelfCount: number;
    sourceRepos: string[];
    recentInsights: Array<{
      id: string;
      timestamp: string;
      sourceRepo: string;
      branch: string;
      filePath: string;
      outcome: string;
      analysis: string;
      patternsLearned: string[];
      neutralizedPatterns: string[];
      harvestedIntoSelf: boolean;
    }>;
  };
  dgmLineage?: DgmLineageSummary;
  selfImproveProof?: SelfImproveProofReport | null;
  intelligenceSummary?: BrainIntelligenceSummary;
  resourceSeeking?: ResourceSeekingSummary;
  replication?: ReplicationSummary;
  capabilityProof?: CapabilityProofSummary;
  scheduler?: SchedulerStatusSnapshot;
}

export interface SchedulerStatusSnapshot {
  enabled: boolean;
  running: boolean;
  intervalMs: number;
  maxCyclesPerRun: number;
  dryRun: boolean;
  consecutiveFailures: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastResultSummary: string | null;
  pausedReason: string | null;
}

export interface ResourceSeekingSummary {
  totalSeeks: number;
  activeUsedSeeks: number;
  totalWebHits: number;
  lastSeekAt: string | null;
  lastQuery: string;
  lastLiveProvidersCount: number;
  lastHeapMb: number;
  recentSeeks: Array<{
    id: string;
    timestamp: string;
    consumer: 'propose' | 'self-enhance' | 'harvest-self' | 'proof';
    filePath: string;
    query: string;
    webHitCount: number;
    liveProvidersCount: number;
    heapUsedMb: number;
    recommendedTournamentDepth: number;
    consumedByPrompt: boolean;
  }>;
}

export interface ReplicationSummary {
  totalReplications: number;
  verifiedReplicas: number;
  remoteSyncCount: number;
  localSubstrateCount: number;
  lastReplicaDigest: string;
  lastTarget: string;
  lastReplicatedAt: string | null;
  recentReceipts: Array<{
    id: string;
    timestamp: string;
    mode:
      | 'substrate-snapshot'
      | 'github-fork'
      | 'github-branch'
      | 'github-system-repo'
      | 'github-push-sync';
    sourceRepo: string;
    targetRepo: string;
    targetBranch: string;
    commitSha?: string;
    bundleDigest: string;
    fileCount: number;
    secretScanPassed: boolean;
    v1GatePassed: boolean;
    verified: boolean;
    detail: string;
  }>;
}

export interface CapabilityProofStatus {
  demonstrated: boolean;
  statusLabel: string;
  evidenceCount: number;
  detail: string;
}

export interface CapabilityProofSummary {
  cognitiveImprovement: CapabilityProofStatus;
  resourceSeeking: CapabilityProofStatus & { unusedInsertedDetected: number };
  autonomousReplication: CapabilityProofStatus;
  updatedAt: string;
}

export interface BrainIntelligenceSummary {
  generation: number;
  compoundingIndex: number;
  totalCyclesDistilled: number;
  verifiedImprovementsCount: number;
  validatedCyclesCount: number;
  repairedCyclesCount: number;
  harmfulCyclesCount?: number;
  overallHelpRate?: number;
  demotedRulesCount?: number;
  distilledRulesCount: number;
  errorFixMemoryCount: number;
  hazardPlaybookCount: number;
  brainSubstrateDigest: string;
  lastDistilledAt: string;
  topRules: Array<{
    id: string;
    category: string;
    pattern: string;
    improvedCount: number;
    validatedCount: number;
    harmfulCount?: number;
    helpRate?: number;
    demoted?: boolean;
    confidence: number;
  }>;
}

export type SelfImproveProofVerdict =
  | 'IMPROVEMENT_DEMONSTRATED'
  | 'BEHAVIOURALLY_VALIDATED'
  | 'STRUCTURALLY_VALIDATED'
  | 'MUTATION_APPLIED'
  | 'HARNESS_PASSED'
  | 'REVERTED_REGRESSION';

export interface SelfImproveProofReport {
  timestamp: string;
  verdict: SelfImproveProofVerdict;
  summary: string;
  baseline: {
    integrityPassed: number;
    integrityTotal: number;
    tscAvailable: boolean;
    tscOk: boolean;
    tscErrorCount: number;
  };
  post: {
    integrityPassed: number;
    integrityTotal: number;
    tscAvailable: boolean;
    tscOk: boolean;
    tscErrorCount: number;
    tscErrorDelta: number;
  };
  guardSelfChecks: {
    passed: boolean;
    truncationBlocked: boolean;
    tsSyntaxBlocked: boolean;
    pythonSyntaxBlocked: boolean;
    shellSyntaxBlocked: boolean;
    differentialRevertTriggered: boolean;
    detail: string;
  };
  behaviouralBenchmark?: BehaviouralBenchmarkResult;
  cognitiveDelta?: CognitiveDeltaMetrics;
  resourceSeek?: {
    query: string;
    webHitCount: number;
    liveProvidersCount: number;
    heapUsedMb: number;
    recommendedTournamentDepth: number;
    consumedByPrompt: boolean;
  };
  replicationReceipt?: {
    mode: string;
    targetRepo: string;
    bundleDigest: string;
    fileCount: number;
    verified: boolean;
    detail: string;
  };
  cycle: {
    targetFile?: string;
    applied: boolean;
    revertedOnPostVerify: boolean;
    llmAvailable: boolean;
    provider: string;
    mutationMode?: 'full-rewrite' | 'surgical-patch';
    beforeSha256: string;
    afterSha256: string;
    analysis: string;
    note: string;
    passToPass: number;
    failToPass: number;
    regressions: number;
    nodeScore: number;
    isResolved: boolean;
  };
}

export interface MutationProposal {
  analysis: string;
  proposedCode: string;
  riskScore: number;
  affectedFiles: string[];
  v1Gate?: V1GateSummary;
}

export interface HealthCheckResult {
  metrics: SaturationMetrics | null;
  overallHealth: 'healthy' | 'warning' | 'critical';
  error?: string;
}

export interface ChatRequestBody {
  message: string;
  history: Message[];
  systemState: SystemState;
}

export interface TestConnectionBody {
  provider: 'github' | LlmProviderId;
  key: string;
  model?: string;
  baseUrl?: string;
}

export interface ScanRepoBody {
  token: string;
  owner: string;
  repo: string;
  branch: string;
}

export interface ReadFileBody {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  path: string;
}

export interface ProposeBody {
  fileContent: string;
  filePath: string;
  apiKeys?: ApiKeys;
  rejectionMemory?: Array<{ filePath: string; reason: string; analysis: string; riskScore: number }>;
}

export interface DebateAgent {
  id: string;
  name: string;
  status: 'active' | 'idle';
  color: string;
  icon: string;
}

export interface WriteFileBody {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  path: string;
  content: string;
  sha: string;
  commitMessage?: string;
}

export interface PendingMutation {
  id: string;
  filePath: string;
  fileSha: string;
  originalContent: string;
  proposedCode: string;
  analysis: string;
  riskScore: number;
  affectedFiles: string[];
  newFiles?: Array<{ path: string; content: string }>;
  status: 'pending' | 'approved' | 'rejected' | 'applied';
  timestamp: Date;
  targetBranch?: string;
  v1Gate?: V1GateSummary;
  wenCategory?: WenDisruptionCategory;
  v1CounterPatch?: V1CounterPatchSummary;
  mutationMode?: 'full-rewrite' | 'surgical-patch';
  patchCount?: number;
  evaluationReport?: DgmEvaluationReport;
  parentNodeId?: string;
}

export interface CoherenceGateResult {
  passed: boolean;
  reason: string;
  riskScore: number;
  saturationWarning: boolean;
  v1Gate?: V1GateSummary;
  evaluationReport?: DgmEvaluationReport;
}

export interface DebateState {
  agents: DebateAgent[];
  currentTopic: string;
  isActive: boolean;
}

export interface AgentVote {
  agentId: string;
  agentName: string;
  vote: 'approve' | 'reject' | 'abstain';
  confidence: number;
  reasoning: string;
  provider: string;
  structuralProposal?: {
    type?: string;
    newPath: string;
    branch?: string;
    rationale?: string;
  };
}

export interface DebateResult {
  success: boolean;
  votes: AgentVote[];
  consensus: 'APPROVE' | 'REJECT' | 'TIED';
  approvals: number;
  rejections: number;
  abstains: number;
  summary: string;
}

export interface RejectionMemory {
  id: string;
  filePath: string;
  reason: string;
  analysis: string;
  riskScore: number;
  timestamp: Date;
}

export interface BranchInfo {
  name: string;
  default: boolean;
}

export interface ImpactAnalysis {
  staticIssues: Array<{ type: string; severity: string; message: string }>;
  llmAnalysis: string;
  llmProvider: string;
  totalIssues: number;
  highSeverity: number;
  mediumSeverity: number;
  lowSeverity: number;
  overallRisk: string;
  summary: string;
}

// ─────────────────────────────────────────────
// Agent Orchestra Types
// ────────────���────────────────────────────────

export type OrchestraMode = 'parallel' | 'debate';

export type OrchestraAgentStatus = 'idle' | 'thinking' | 'responded' | 'error';

export interface OrchestraAgentConfig {
  id: string;
  name: string;
  color: string;
  icon: string;
  systemInstruction: string;
}

export interface OrchestraAgentResult {
  agentId: string;
  agentName: string;
  status: OrchestraAgentStatus;
  response: string;
  provider: string;
  timestamp: string;
  latencyMs: number;
}

export interface OrchestraDebateTurn {
  round: number;
  responses: OrchestraAgentResult[];
}

export interface OrchestraDiagnosticLog {
  id: string;
  timestamp: string;
  type: 'call' | 'response' | 'error' | 'info';
  agent?: string;
  provider?: string;
  message: string;
  latencyMs?: number;
}

export interface OrchestraState {
  isActive: boolean;
  mode: OrchestraMode;
  topic: string;
  rounds: number;
  isRunning: boolean;
  agentConfigs: OrchestraAgentConfig[];
  agents: Array<{
    id: string;
    name: string;
    color: string;
    icon: string;
    status: OrchestraAgentStatus;
    response: string;
    provider: string;
    latencyMs: number;
  }>;
  debateTurns: OrchestraDebateTurn[];
  diagnosticLogs: OrchestraDiagnosticLog[];
  showConfigModal: boolean;
  showDiagnostic: boolean;
}
