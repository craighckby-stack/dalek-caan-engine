# ⚙️ Orchestration Engine Technical Specification: Evolution Pipeline

This document establishes the formal contract, workflow, and quality gating mechanism for the Evolution Orchestration System. It is the singular source of truth for all interactions with the mutation pipeline, directly integrating principles from the autonomous loop (`craighckby-stack/loop-v2`), distributed tracing (`craighckby-stack/Distributed-Cron-Go`), and data hygiene derived from `craighckby-stack/Git-Secret-PII-Sanitizer`.

## 🎯 Architectural Goal

The system's primary directive is bounded, autonomous, and verifiable code improvement. All mutations must result in a traceable, scored, and deterministic outcome, adhering to strict quality gates.

## ➡️ Data Contracts (Formal Schemas)

The core contracts define the system's immutable data shape, designed for strict TypeScript enforcement. These structures dictate the boundary between external input and internal processing.

### `MutationRequest` (Input):
*   **Source:** `repositoryId` (String) - Unique location identifier for source codebase.
*   **Strategy:** Enum - Must strictly be `'base'`, `'refactor'`, or `'optimize'`. Enforces bounded mutation.
*   **Tuning:** `model` (String), `temperature` (Number, strictly $\in [0.0, 1.0]$), `maxRetries` (Number, strictly $\ge 1$).
*   **Safety:** `idempotencyKey` (String) - Enforces safe re-runs using HTTP idempotency patterns, checked against a centralized ledger.

### `ExecutionResult<T>` (Output Contract):
This aggregate type encapsulates the entire outcome:
*   `data`: `MutatedOutput` (Resultant code structure and change log).
*   `scores`: Mandatory `ScoreMatrix` (Readability, Safety, Performance, Security).
*   `metadata`: Comprehensive trace data (`traceId`, `durationMs`, `model`, `tokens`, `timestamp`).
*   `health`: Optional `SystemHealth` for infrastructure telemetry.
*   `error`: Optional `EvolutionError` for deterministic failure reporting.

**Sub-Contracts Detail:**
*   **`ScoreMatrix`:** Quality gate enforced during execution. **CRITICAL:** Any score below configured internal threshold (e.g., Security $< 0.8$) mandates HALT; non-compliance results in explicit rejection.
*   **`EvolutionError`:** Standardized error handling (`code`: String, `message`: String, `stack`: String) for upstream consumption. Prevents ambiguous failure states.
*   **`MutatedOutput`:** Must contain `appliedChanges` (detailed list of diffs) and an `analysisSummary` derived from the execution trace.

## 🔄 Evolutionary Workflow Blueprint (Deterministic Path)

1.  **Request Ingress:** Receive and parse `MutationRequest`.
2.  **Pre-Flight Validation:** Validate `strategy` enum and check `idempotencyKey` against the centralized ledger. **Mandatory boundary check** for parameters (e.g., temperature $\in [0.0, 1.0]$).
3.  **Execution & Monitoring:** Execute mutation process, capturing `ExecutionMetadata` (timing, tokens, `traceId`). Must include robust `try...catch` for guaranteed error capture.
4.  **Quality Gate:** Post-execution, calculate `ScoreMatrix`. If any criterion fails the mandatory threshold, **HALT** immediately; do not proceed to Result Structuring.
5.  **Result Structuring:** Construct deterministic `ExecutionResult` containing `MutatedOutput` and all metrics.
6.  **Response Egress:** Return `StatusResponse` (`completed`/`failed`) with the encapsulated result/error.

## 🔗 System Integration Context (Siphoning & Hardening)

*   **Loop Integrity:** Adopts validation rigidity from `craighckby-stack/loop-v2` (only passing, validated, *tested* changes are emitted; failed runs are logged deterministically).
*   **Observability:** Mirrors full-chain tracing capabilities established in `craighckby-stack/Distributed-Cron-Go` (Trace IDs are primary linkage mechanisms).
*   **Security Posture:** Enforced by the mandatory, high-priority `security` score in `ScoreMatrix` (aligned with `Git-Secret-PII-Sanitizer` principles for data hygiene during mutation).

## ⚠️ Mutation Safety Directives (Pruning Errors)

*   **Error Handling:** All asynchronous paths MUST use explicit `try...catch` blocks to populate `EvolutionError`, preventing unhandled memory leaks and silent failures.
*   **Resource Cleanup:** External resource handles (e.g., API sessions, file streams) MUST be captured and explicitly torn down within the execution scope (guaranteed teardown).
*   **Boundary Check:** Input parameters (`temperature`, `maxRetries`) must be sanitized against logical boundaries *before* external API calls are initiated. This prevents resource exhaustion.