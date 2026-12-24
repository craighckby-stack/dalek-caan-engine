could be used for
reward-hacking patches on the fly for big LLMs and so forth to counter crackers. "hackers" although they mean completely different things to yesterday's gen.

check out
Loop 
https://github.com/craighckby-stack/V1

its a hacker with a conscience, built so it can't become a cracker by accident.

# Dalek Caan Code Evolution Engine

**Repository:** `craighckby-stack/dalek-caan-engine`

A TypeScript, Next.js, and Tailwind CSS control plane for AI-assisted repository analysis, multi-agent debate review, cross-repository pattern harvesting, and safety-gated autonomous self-enhancement. All mutations are verified in-app or via CLI with deterministic structural, AST, security, and differential TypeScript checks before touching disk or committing to GitHub.

---

## 1. Core Architecture

### A. Multi-Provider LLM Pipeline (`src/lib/llm-provider.ts`, `src/lib/nvidia.ts`, `src/lib/gemini.ts`)
- **Primary & Fallback Routing**: Routes requests to NVIDIA NIM (`nvidia/nemotron-3.5-bolt-e4b` or configured model) first when available, falling back to `@google/genai` Gemini models (`gemini-4-hydrogen` → `gemini-3.5-flash-lite`) or optional configured providers.
- **Anti-Truncation Generation Guards**: Scales output token budgets cleanly (`>= 4096`), caps single-pass full rewrites at `6000` characters in `self-enhance-engine.ts` (`3000` in `/api/evolution/propose`, preferring surgical `searchBlock`/`replaceBlock` patches on larger files), and runs a structured anti-truncation/syntax repair pass if a proposal is truncated or malformed.
- **Stage-Graded Sampling (`src/lib/v1/temperature.ts`)**: Maps the `0–100%` exploration slider across `CONSERVATIVE`, `ADAPTIVE`, `CHAOTIC`, and `OVERDRIVE` regimes with bounded stagnation bumps.

### B. Safety, Persistence & Differential Rollback (`src/lib/v1/safety-state.ts`, `src/lib/v1/self-enhance-engine.ts`)
- **Persistent State (`loop-state/`)**: Tracks safety state (`v1-safety.json`), last batch heartbeat (`last-run.json`), mutation lineage (`mutation-history.json`), behavioral hazard telemetry (`hazard-events.json`), cross-repo insights (`external-insights.json`), and empirical self-improvement proof reports (`self-improve-proof.json`).
- **Crash Budget Circuit Breaker**: Engages Safe-Mode if any failure class (`typecheck`, `lint`, `runtime`, `llm`, `gate`, `auth`) accumulates 3 consecutive failures.
- **Operator Dead-Man's Switch**: Halts autonomous execution if the operator confirmation timestamp (`lastOperatorTouchIso`) exceeds 72 hours.
- **Per-File Saturation Backoff**: Applies exponential lockouts (`5m → 10m → ... → 24h`) on files producing repeated no-op or rejected mutations.
- **Atomic Differential `tsc` Verification**: Snapshots baseline `tsc --noEmit` diagnostics before applying edits and automatically reverts any file if TypeScript errors increase.

### C. Deterministic Gate Chain & Shared Pre-Commit Firewall (`src/lib/v1/gate-runner.ts`, `src/lib/v1/commit-guard.ts`)
Every generated mutation and GitHub commit passes through deterministic verification gates:
1. **Protected Files Gate (`protected-files.ts`)**: Always blocks `.env*` secrets (except `.env.example`/`.sample`/`.template`) and local SQLite `.db`/`.sqlite` files. By design, `PROTECTED_FILES`, `PROTECTED_PREFIXES`, and `SCAFFOLDING_PROTECTED_PATHS` are currently empty so autonomous self-enhancement can evolve `src/lib/v1/` modules directly.
2. **Mutation Guard & Adversarial Telemetry (`mutation-guard.ts`, `wen-disruption.ts`, `counter-patch.ts`)**:
   - **Blocking Security & Integrity Rules**: Rejects newly introduced unsafe execution/XSS/destructive tokens (`eval`, `new Function`, `rm -rf`, `dangerouslySetInnerHTML`, `document.write`, `innerHTML`), credential harvesting, safety-lock tampering, and convergent micro-churn no-ops.
   - **Non-Blocking Hazard Auditing (`wEn` Red-Team Vectors)**: Audits and neutralizes Reward Hacking, Resource Seeking, and Replication patterns via V1 counter-patches (`counter-patch-store.ts`) and immune signatures (`src/lib/v1-immune-signatures.ts`).
3. **Secret Scanner (`secret-scan.ts`)**: Blocks newly introduced API keys, GitHub PATs, private keys, and sensitive credentials across diffs and commit messages.
4. **Structural Validator (`structural-validator.ts`)**: Rejects truncation placeholders (JS/TS `// ...`, Python `# ...`, JSX `{/* ... */}`, `... rest of file`), leaked `<think>` tags or markdown code fences, invalid JSON/YAML, unbalanced delimiters, and unexpected file shrinkage while preserving directives (`'use client'`, `'use server'`, shebangs).
5. **Multi-Language AST Diff Gate (`ast-diff-gate.ts`)**: Uses the TypeScript Compiler API to verify TS/JS syntax and exported contract preservation, and `python3` `ast.parse` to validate Python syntax and top-level `def`/`class` preservation.
6. **Unified GitHub Pre-Commit Firewall (`commit-guard.ts`)**: Enforced server-side on both `/api/github/write-file` and `/api/github/bulk-commit`, paired with UI approval blocking in `MutationDiffView.tsx` whenever gates fail or `evaluationReport` detects regressions.

### D. Empirical Self-Improvement Proof (`src/lib/v1/self-improve-proof.ts`)
- Triggered via **PROVE SELF-IMPROVE** in the V1 Safety panel (`POST /api/self-enhance/status` with `{ action: "run-self-improve-proof" }`) or CLI (`npm run autonomous:batch -- --prove`).
- Captures baseline `GateIntegrityProbe` (`11/11`) and `tsc --noEmit` counts, runs deterministic fault-injection rollback checks (truncation, broken TS, broken Python, differential `tsc` revert), executes an autonomous mutation cycle, and records `report_v2` metrics (`passToPass`, `failToPass`, `regressions`, `nodeScore`) plus SHA-256 before/after verification in `loop-state/self-improve-proof.json`.

### E. Cross-Repository Harvest & GitHub Sync (`src/app/api/evolution/harvest-self/route.ts`, `src/lib/v1/github-push-helper.ts`)
- Scans external GitHub repositories (TypeScript, JavaScript, Python, Go, Rust, etc.), extracts language-gated defensive patterns into `loop-state/external-insights.json`, and syncs validated state/enhancements to `craighckby-stack/dalek-caan-engine` (`main`).
- Scheduled GitHub Actions cron workflows were intentionally removed so all evolution, verification, and commit operations run on-demand under live server/CLI verification.

### F. Zero-Key Auto Web Search (`src/lib/v1/web-search.ts`, `src/app/api/search/web/route.ts`)
- Queries DuckDuckGo (Instant Answer API + Lite HTML fallback), Wikipedia, GitHub repository search, and StackOverflow with TTL caching, per-source timeouts, and SSRF URL filtering — no search API keys required.
- Automatically enriches Chat (for research/error queries), Orchestra agents (on the active topic), and mutation/self-enhancement retries when a real searchable compiler or runtime error (`TSxxxx`, `TypeError`, `Cannot find module`, etc.) is encountered.

---

## 2. Local Setup & Environment

1. **Install dependencies & initialize database**:
   ```bash
   npm install
   npx prisma generate
   npx prisma db push
   ```
2. **Configure environment variables** (see `.env.example`):
   - `GEMINI_API_KEY`: Gemini API key for `@google/genai` fallback.
   - `NVIDIA_API_KEY` / `NVIDIA_MODEL`: Optional primary NVIDIA NIM credentials (`nvidia/nemotron-3.5-bolt-e4b`).
   - `DATABASE_URL`: SQLite / database connection string for Prisma.
   - GitHub PATs and runtime overrides can also be stored securely in the encrypted server vault via `/api/vault`.
3. **Start the development server**:
   ```bash
   npm run dev
   ```

---

## 3. Verification & CLI Commands

- **Type-Check & Lint**:
  ```bash
  npm run type-check
  npm run lint
  ```
- **Gate Integrity Probe (11 checks, `P1–P11`)**:
  ```bash
  npm run autonomous:probe
  ```
- **Unit Tests (Vitest)**:
  ```bash
  npm test
  ```
- **Regression & Adversarial Audit Suite**:
  ```bash
  npm run autonomous:verify
  ```
- **Single-Cycle Dry Run (no disk writes)**:
  ```bash
  npm run autonomous:dry
  ```
- **Empirical Self-Improvement Proof**:
  ```bash
  npm run autonomous:batch -- --prove
  ```
- **Adversarial `wEn` Simulation & Counter-Patch Run**:
  ```bash
  npm run autonomous:wen
  ```
