# ⚙️ Autonomous Code Evolution API Blueprint (`src/app/api/`) - DARLEK CANN Control Plane

This API module constitutes the central contract and execution governor for the autonomous, self-mutating code evolution system. It rigidly enforces high-integrity engineering patterns derived from global best practices (Microsoft, Google) and specialized user projects (`craighckby-stack/loop-v2`, `craighckby-stack/EMG`, `craighckby-stack/Distributed-Cron-Go`).

## 🎯 Architectural Imperatives & Safety Protocols
* **Deterministic Mutation:** All proposed changes MUST pass integrated, pre-defined test gates (`gateTests`). Non-passing changes are atomized and rejected to prevent state corruption. (Alignment: `loop-v2`)
* **State Integrity:** State transitions are managed via `LoopState`, bounded by quantifiable crash budgets (LLM calls, compute cycles) preventing runaway processes.
* **Resilience Protocol:** Operation is shielded by Circuit Breaking (`CircuitBreakerConfig`) and layered, structured error handling (`ApiError`). Simple string errors are a system failure, treated as critical boundary violations.
* **Traceability Mandate:** Every operation MUST emit a fully structured `TelemetryEvent` and update an immutable `AuditTrail` for end-to-end accountability. (Alignment: `Distributed-Cron-Go`)

## 🔗 System Integration Schema (Siphon Mapping)
This control plane orchestrates the following integrated pipelines, synthesizing concepts from global elite and user repositories:
1. **Batch Execution:** Corresponds to `AutonomousBatchRequest`, implementing robust, idempotent processing mirrors from `craighckby-stack/Distributed-Cron-Go` (including proper resource locking/concurrency control via `FileLock`).
2. **AI Context Grounding:** Leverages `PrefetchRequest` for initial cognitive state establishment, aligning with domain knowledge synthesis found in `craighckby-stack/KronDocs`.
3. **Guardrails & Termination:** Integrates self-stopping logic, resource metering, and security sanitization similar to `craighckby-stack/EMG` (e.g., PII sanitization mirroring `craighckby-stack/Git-Secret-PII-Sanitizer`).

## 📝 API Contract Definitions (Governing Interfaces)
The following contracts define state transitions and service interaction via defined API routes:

* **Audit Verification:** `POST /api/verify-audit` $ightarrow$ `VerifyAuditResponse` (Ensures process completeness and accountability by validating the generated `AuditTrail`).
* **Batch Operations:** `POST /api/batch-run` $ightarrow$ `{ BatchJob, BatchResult }` (Manages concurrency, retry logic, and success serialization for `AutonomousBatchRequest`).
* **System Lock:** `POST /api/acquire-lock` $ightarrow$ `FileLock` enforces necessary atomic/exclusive access against file system mutations across the mutation pipeline.

## 🔬 Advanced Data Structures Reference
* **Error Handling:** Utilize `ApiError` with granular `ErrorDetails` payload structure, eliminating runtime ambiguity.
* **Risk Profiling:** `HazardReport` and `SessionMetrics` provide measurable, actionable risk profiles for each execution epoch.
* **Control Flow:** `LoopState` strictly tracks critical resource expenditure across all phases (Typecheck, Lint, Runtime Execution, LLM Inference).

## 🚀 Mandatory Workflow Execution Flow (Atomic & Test-Gated)
1. **Input Receipt:** Consume `AutonomousBatchRequest` (via `/api/batch-run`).
2. **Pre-Flight Check:** Validate `CircuitBreakerState` and acquire mandatory `FileLock` (via `/api/acquire-lock`).
3. **Execution Phase:** Execute configured `strategies` across specified `repository` sets.
4. **Gating Enforcement:** Execute `gateTests`. **Failure MUST halt progress, yielding a precise `GateEvaluationResult` and initiating a `HazardReport`.** (Strict alignment with `loop-v2`).
5. **Terminal State:** Emit conclusive `TelemetryEvent`, finalize `LoopState`, and return definitive status via `VerifyAuditResponse` (via `/api/verify-audit`).

---

**Technical Note:** For complete implementation logic, interface definitions, and type enforcement, reference the corresponding TypeScript/TSX modules in adjacent source directories within the repository architecture. Adherence to strict TypeScript typing (Global Microsoft/TypeScript context) is non-negotiable. Maintain DRY principles inherited from foundational projects like `EMG`.