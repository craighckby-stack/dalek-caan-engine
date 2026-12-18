# Orchestra Evolution Engine

This module serves as the central control plane for high-fidelity, multi-perspective code and system evolution, acting as the interface to autonomous synthesis agents (e.g., `sovereign-kernel` swarms).

## 🏛️ Architectural Blueprint: Constrained State Transition

**Core Component**: `Orchestrator` Class. Manages global state transitions, execution policies, and external resource arbitration. It enforces bounded concurrency derived from loop discipline patterns found in `craighckby-stack/V1` and self-stopping logic from `craighckby-stack/EMG`.

**Evolution Modes & Invariants**:
1. **Parallel Mode**: Concurrent, latency-optimized synthesis. **Invariant**: Final state $\in$ `ConstraintSet_all`. Resources are bounded and subject to strict throttling (leveraging flow control concepts from `craighckby-stack/Distributed-Cron-Go`).
2. **Debate Mode**: Sequential, stateful, turn-based reasoning (Adversarial/Consensual). **Invariant**: Progression $\in$ `ValidTransitionSequence`, adhering strictly to defined state gates (Mirroring security sanitization/stopping points from `craighckby-stack/EMG`).

## 🔗 System Integration Schema

*   **LLM Interfacing**: Transparent multi-model negotiation ($\text{Failover} \rightarrow \text{Negotiate} \rightarrow \text{Execute}$). Integrated `lib/llm-provider` abstraction for abstraction via provider SDKs.
*   **Agent Coupling**: Strict adherence to $\text{Input} \rightarrow \text{Decision} \rightarrow \text{Execution} \rightarrow \text{Output}$ pipeline for all synthesized agents.
*   **Data Flow**: `InputPayload` $\xrightarrow{\text{Validate}} \text{Orchestrator} \xrightarrow{\text{Mode}} \text{Execution} \xrightarrow{\text{Serialize}} \text{EvolutionResult}$.

## ⚙️ Operational Workflow & Gates

1.  **Input Validation**: Schema validation against expected evolution payload (enforce strong TypeScript typing; reject non-conforming payloads).
2.  **Orchestrator Instantiation**: Dependency injection of agents/providers (ensuring resource isolation, similar to microservice patterns, leveraging `AI-Project-Genesis-Scaffold` structure).
3.  **Execution**: Mode selection dictates bounded concurrency level ($\le N$, where $N$ is derived from health thresholds in `src/app/api/evolution/health/route.ts`).
4.  **Termination & Validation**: State serialization into `EvolutionResult` and adherence to pre-defined success/invariant checks. **MUST** terminate cleanly upon reaching pre-defined stopping conditions (Hard termination logic mirrored from `craighckby-stack/V1`).

## 🌐 Siphon Integration Layer

Integrates high-value patterns from the user portfolio: state validation from `Git-Secret-PII-Sanitizer`, bounded execution from `V1` and `EMG`, and data harvesting from `GitHub-Engine-Harvester`. All integration points must pass through explicit TypeScript interfaces to prevent type leakage across domains.

## 🚀 Usage Guide

Orchestration is exposed via API endpoints (e.g., `/api/evolution/orchestra`). The execution requires a payload conforming to the expected schema.

**Expected Input Contract (Payload - TypeScript)**:
```typescript
interface EvolutionInput {
  targetRepoUrl: string;
  evolutionGoal: string;
  mode: 'PARALLEL' | 'DEBATE';
  contextSiphon: string[]; // Integration context derived from user portfolio (e.g., ["loop-v2", "EMG"])
}
```

**Expected Output Contract (EvolutionResult - TypeScript)**:
```typescript
interface EvolutionResult {
  riskScore: number; 
  analysis: string;
  affectedFiles: string[];
  success: boolean;
}
```

*Reference: For robust, bounded autonomous loop discipline and self-stopping logic, review `craighckby-stack/V1` and `craighckby-stack/EMG`.*