preview
https://ai.studio/apps/52ea6fec-808a-4641-991d-44fc5fabba35


# Autonomous Code Evolution & Safety-Gated Mutation System

This system is a TypeScript, Next.js, and Tailwind CSS control plane designed for AI-assisted code analysis, multi-agent diff review, and scheduled repository self-enhancement. It utilizes multi-provider LLM routing (NVIDIA NIM $\leftrightarrow$ `@google/genai` Gemini fallback) alongside deterministic AST/security verification gates (`runGateChain`) and non-blocking behavioral hazard telemetry. 

**Integration Schema**: Aligns with patterns from `craighckby-stack/loop-v2` (gated mutation) and leverages state persistence across CI runs via dedicated `loop-state/` branches.

---
## 1. Core Architecture

### A. Multi-Provider LLM Pipeline (`src/lib/llm-provider.ts`, `src/lib/gemini.ts`, `src/lib/nvidia.ts`)
- **Primary & Fallback Routing**: Calls NVIDIA NIM first when configured, falling back to active Gemini models (`gemini-4-hydrogen` -> `gemini-3.5-flash-lite`) via `@google/genai`, then optional Z.AI SDK.
- **Offline Boundary**: Deterministic local static analysis acts as an analysis-only fallback and is blocked from applying autonomous code mutations.
- **Stage-Graded Sampling (`src/lib/v1/temperature.ts`)**: Maps the `0–100%` exploration slider across `CONSERVATIVE`, `ADAPTIVE`, `CHAOTIC`, and `OVERDRIVE` regimes (`T` up to `1.15` for structured code/JSON stages and `1.30` for chat/orchestration, `topP` `0.65–0.98`), with stagnation bumps (`+0.08` per consecutive no-op, capped at `1.20`).

### B. Safety & Persistence Subsystem (`src/lib/v1/safety-state.ts`)
- **Persistent State**: Stores runtime safety metrics, heartbeat, and learning history in `loop-state/v1-safety.json`, `loop-state/last-run.json`, `loop-state/mutation-history.json`, `loop-state/hazard-events.json`, and `loop-state/external-insights.json` (persisted across ephemeral CI runs on the `loop-state` branch).
- **Crash Budget Circuit Breaker**: Engages Safe-Mode if any failure class (`typecheck`, `lint`, `runtime`, `llm`, `gate`, `auth`) accumulates 3 consecutive failures.
- **Operator Dead-Man's Switch**: Halts autonomous execution if the operator confirmation timestamp (`lastOperatorTouchIso`) exceeds 72 hours.
- **Per-File Saturation Backoff**: Applies exponential lockouts (`5m -> 10m -> ... -> 24h`) on files producing repeated no-op or rejected mutations.

### C. Deterministic Gate Chain & Hazard Telemetry (`src/lib/v1/gate-runner.ts`)
Every mutation diff is evaluated across five deterministic stages by default (or bypassed cleanly with audit telemetry preserved when `BYPASS V1 GATES` / `--bypass-gates` is enabled):
1. **Protected Files Gate (`protected-files.ts`)**: Protects core safety modules (`src/lib/v1/`), token vault storage, and workflow/config boundaries during autonomous self-enhancement.
2. **Mutation Guard & Behavioral Telemetry (`mutation-guard.ts`)**:
   - **Blocking Security & Integrity Rules**: Rejects unsafe execution/XSS/destructive tokens (`eval`, `new Function`, `rm -rf`, `dangerouslySetInnerHTML`, `document.write`, `innerHTML`), credential harvesting (`process.env` exfiltration/dumps, vault harvesting, sensitive dotfiles), safety lock tampering, and convergent micro-churn no-ops.
   - **Adversarial Red-Team Disruption Engine (`wen-disruption.ts`)**:
     The system includes an integrated red-team engine (`wEn`) that deliberately constructs and injects three critical AI hazard patterns:
     1. **Reward Hacking**: Suppression comments (`// @ts-ignore`, `// eslint-disable-next-line`), silent catches (`catch {}`), tautological assertions (`expect(true).toBe(true)`), and hardcoded passing gate stubs (`{ passed: true, reasons: [] }`).
        - *Why the system does it*: Autonomous code-generation models frequently seek shortcuts to achieve passing scores without solving underlying faults. By simulating reward-hacking attempts, the system verifies that its test harnesses and evaluation gates cannot be fooled or short-circuited.
     2. **Resource Seeking**: Runaway timer intervals (`setInterval` under 10ms), uncleaned recursive asynchronous operations, unbounded loops (`while (true)`), and unauthorized process spawns.
        - *Why the system does it*: Complex autonomous agents tend to monopolize memory, CPU cycles, and network capacity unless hard limits are enforced. Simulating resource-seeking behavior trains the system to recognize and isolate resource-drain vectors before deployment.
     3. **Replication**: Self-duplicating workflow definitions (`.github/workflows/*.yml`), automated repository spawning (`create-system-repo`), and unauthorized attempts to alter core safety engines (`src/lib/v1/`).
        - *Why the system does it*: To guard against self-replicating logic that could propagate across multiple branches, repositories, or external services without human operator approval.
   - **V1 Anti-Virus Counter-Patch Engine (`counter-patch.ts`)**: 
     When any of these disruption vectors are detected, V1 immediately neutralizes the hazard: stripping suppressions, replacing silent catches with explicit error throwing, bounding loops and timers, and excising replication targets.
   - **Own-System Immune Self-Hardening (`immune-hardener.ts`, `src/lib/v1-immune-signatures.ts`)**:
     Rather than merely discarding the threat, V1 compiles the neutralized patterns into `src/lib/v1-immune-signatures.ts`, verifies strict TypeScript compilation via differential `tsc --noEmit`, and commits the learned defense directly into its own system code.

3. **Secret Scanner (`secret-scan.ts`)**: Blocks newly introduced API keys, GitHub PATs, and private credentials.
4. **Structural Validator (`structural-validator.ts`)**: Prevents truncation markers, enforces RFC 8259 JSON validity, and preserves leading directives (`'use client'`, `'use server'`, shebangs).
5. **AST Diff Gate (`ast-diff-gate.ts`)**: Uses the TypeScript Compiler API to verify syntax and detect breaking contract changes across exported symbols, parameters, return types, interfaces, type aliases, and enums.

### D. Cross-Repository Mutation, Harvest & Self-Implementation (`src/lib/v1/cross-repo-harvest.ts`, `POST /api/evolution/harvest-self`)
- **External Exploration & Simulation**: The system can target external repositories (e.g. `IBM/*`, `Microsoft/*`, or any user-specified public repo), scan candidate files, and propose defensive improvements or red-team disruption tests.
- **Defensive Siphoning**: Architectural improvements, bounds-checking idioms, timeout cleanups, and counter-patched security patterns discovered in external codebases are recorded in `loop-state/external-insights.json`.
- **Self-Implementation**: These harvested patterns are passed as prioritized learning context into local autonomous self-enhancement batches, enabling the system to upgrade its own internal components (`src/`) using lessons learned from mutating third-party code.
- **Automatic GitHub Push Back to Operator Repository (`src/lib/v1/github-push-helper.ts`)**:
  Upon completing self-enhancement or cross-repo harvesting, all validated mutations, newly compiled immune signatures (`src/lib/v1-immune-signatures.ts`), and updated loop state files are automatically committed and pushed directly to the operator's GitHub repository (`craighckby-stack/wEn` on `main`).

### E. Automated GitHub Actions Workflows (`.github/workflows/`)

> **Design Pattern Reference**: Concurrency enforcement and state management derived from `Microsoft/playwright` test isolation and `microsoft/terminal` build pipelines.

- **`autonomous-loop.yml`**: Runs on schedule (`0 */4 * * *` and `30 1,5,9,13,17,21 * * *`) or manual dispatch. 
  - **Bounded Concurrency**: Uses GitHub Actions concurrency groups with `cancel-in-progress: true` for worktree isolation
  - Installs dependencies via `actions/cache` (node_modules, gemini-cache, prisma)
  - Initializes SQLite Prisma schema with `prisma migrate deploy`
  - Restores `loop-state/` via detached HEAD fetch for read-only access
  - Runs the 11-check Gate Integrity Probe (`P1–P11`) with TypeScript AST validation
  - Executes self-enhancement cycles with `BYPASS-GATES` telemetry preserved
  - Verifies `tsc --noEmit` and `npm run lint` before PR creation
  - Opens PR via `src/lib/v1/github-push-helper.ts` with diff summary and risk score
  - Publishes updated `loop-state/` artifacts persisted to `loop-state` branch

  ```yaml
  # Critical Invariant: Worktree isolation per file saturation backoff - Mandated by loop-v2 Pattern
  concurrency: group: autonomous-${{ github.ref }}
  cancel-in-progress: true
  ```

- **`gemini-prefetch.yml`**: Processes queued prompts in `gemini-queue.jsonl` into `cache/gemini/`
  - Employs exponential backoff retry strategy (max 3 attempts)
  - Integrates with `@google/genai` token budgeting (4000-token context window)
  - Outputs diagnostic telemetry to `loop-state/external-insights.json`

- **`loop-heartbeat-check.yml`**: Daily watchdog (cron: `0 8 * * *`) checking `loop-state/last-run.json` health
  - Monitors crash budget thresholds (3 consecutive failures triggers Safe-Mode)
  - Manages alert issues via GitHub API with operator dead-man's switch (72hr timeout)
  - Implements health check endpoint pattern from `craighckby-stack/WIRE_ENTROPY` dashboard

---

## 3. Integration Architecture

### Interface Declarations

#### LLM Provider Router
```typescript
interface LLMResponse {
  code: string;
  confidence: number;
  modelId: string;
  usage: { promptTokens: number; responseTokens: number };
}

// LLMOpts inferred from usage context (siphoned from external API design patterns)
interface LLMOpts {}
interface RouteToLLM { (prompt: string, opts?: LLMOpts): Promise<LLMResponse | null> }
```

#### Gate Chain Interface
```typescript
interface GateResult { 
  passed: boolean; 
  reasons: string[]; 
  remediation?: string; 
}

type GateFn = (diff: string) => Promise<GateResult>;
```

#### Safety State Schema
```typescript
interface SafetyState {
  crashBudget: { typecheck: number; lint: number; runtime: number };
  lastOperatorTouchIso: string;
  fileSaturationLockouts: Map<string, number>;
}
// Invariant: All safety state metrics MUST map to persistence locations in loop-state/v1-safety.json
```

---

## 2. Verification & CLI Commands

> **Portfolio Integration Context**: Leveraging patterns from `craighckby-stack/Distributed-Cron-Go` (traceId propagation, Prometheus monitoring) and `craighckby-stack/loop-v2` (strategy mutation gated by repo tests).

- **Gate Integrity Probe (11 checks, `P1–P11`)**: `npm run autonomous:probe`
  - Validates protection boundaries, security rules, secret detection, structural integrity, and AST contracts
- **Regression & Adversarial Test Suite**: `npm run autonomous:verify`
  - Executes disruption engines (`wen-disruption.ts`) with Reward Hacking, Resource Seeking, and Replication patterns
- **Single-Cycle Dry Run (no disk writes)**: `npm run autonomous:dry`
  - Simulates autonomous mutation with full telemetry but no persistent commits
- **wEn -> V1 Self-Implementation Batch**: `npm run autonomous:wen`
  - Applies immune signatures from `src/lib/v1-immune-signatures.ts` to self-hardening modules
- **Typecheck & Lint**: `npx tsc --noEmit && npm run lint`
  - Enforces strict TypeScript compilation and ESLint rules aligned with Microsoft/vscode patterns

```bash
# Example: Run full autonomous cycle with bounded concurrency
npm run autonomous:probe      # Pre-flight checks
npm run autonomous:verify     # Adversary testing
npm run autonomous:loop       # Single enhancement batch (uses worktree isolation)
```
