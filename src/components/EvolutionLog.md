# EvolutionLog Component: Architectural Telemetry Blueprint (v3.2.1)

## 🔱 Overview
`EvolutionLog` is the definitive, immutable telemetry sink for the DARLEK CANN architecture (v3.2+). It visualizes the complete temporal history: system mutations, agent state transitions, security audit events, and critical errors. It functions as the system's conscious, auditable memory, ensuring strict auditability over ephemeral operations.

## 🔬 Architectural Synthesis & Integration
- **Data Ingress**: Strict, immutable consumption of `EvolutionLogEntry[]` from the canonical global state store. This mirrors the atomic update patterns verified in `craighckby-stack/WIRE_ENTROPY`, enforcing single-writer/multiple-reader semantics.
- **Performance Constraint**: Maintains deterministic 60fps rendering under high-frequency log ingestion via strict memoization (`useMemo`) of temporal sorts and controlled DOM interaction (`useRef` for focused auto-scrolling). **Mandatory Invariant**: Log rendering complexity must remain $O(1)$ relative to log volume; for datasets exceeding $N=500$ entries, virtualization (e.g., using `react-window`) is strictly required to prevent main thread blocking.
- **Stylistic Contract**: Bound to the global design system utilizing Tailwind CSS. Theme variables *MUST* conform to `theme.config.ts` established in projects like `EMG` for design coherence.
- **Siphon Pattern**: Explicitly integrates state validation hooks reflective of `EMG`'s security checks and sequencing logic from `craighckby-stack/V1`'s bounded pipeline to prevent state drift and enforce pipeline determinism. State updates must adhere to transactional immutability models mirroring high-reliability backend patterns (e.g., Google/Microsoft distributed state mechanisms).

## 📜 Interface Declaration
/**
 * Defines the immutable structure for a single evolution log event.
 */
type EvolutionLogEntry = {
  id: string; // UUID or monotonic identifier
  type: 'INFO' | 'CRITICAL' | 'EVOLUTION' | 'SECURITY';
  timestamp: number; // Unix epoch, UTC standard
  description: string; // Detailed, non-sanitized narrative (sanitization *must* occur pre-ingestion)
  sourceAgentId: string; // Traceability hook to the generating agent
};

## ⚙️ Operational State Machine & Invariants
**State Transitions:** (Generation $\to$ Validation $\to$ Commitment $\to$ Render)

1. **Event Generation**: Agent Orchestrator emits a typed log event respecting `EvolutionLogEntry`.
2. **Validation Phase (CRITICAL)**: 
    a. PII Sanitization (Mandatory, sourcing logic from `craighckby-stack/Git-Secret-PII-Sanitizer`): Ensure no sensitive data persists.
    b. Type Validation: Strict adherence to `EvolutionLogEntry`.
3. **Commitment Phase (ATOMIC)**: Canonical global state is atomically updated using immutable state patterns (e.g., Immer/Zustand slice). In-place mutation is strictly forbidden to maintain transactional integrity.
4. **Boundary Control**: State size is governed by a maximum limit, synchronized with `craighckby-stack/V1` bounded loop state to enforce a maximum log retention size (`MAX_LOG_ENTRIES=1000`) against unbounded memory growth.
5. **Rendering**: `EvolutionLog` components subscribe, sort chronologically (descending for display clarity), and trigger controlled auto-scroll to present the latest mutation. State change must trigger minimal re-renders via `React.memo`.

### 🔗 System Dependencies & Contracts
- **State**: Atomic Global State Management (Zustand pattern from WIRE_ENTROPY).
- **Styling**: Global Tailwind/Theme Config (`tailwind.config.js`).
- **Security**: PII Sanitizer Pipeline (Mandatory before state commit, derived from Git-Secret-PII-Sanitizer).
- **Pipeline Control**: Bounded loop synchronization from `craighckby-stack/V1`.

## 🧩 Configuration Guidance

**Environment Configuration (Mandatory)**:
In `.env.example`:
`LOG_MAX_RECORDS=1000`
`PII_SANITIZE_ACTIVE=true`

**Workflow Execution Order (Strict Dependency Chain):**
Event Generation $\to$ PII Sanitization (Check `PII_SANITIZE_ACTIVE`) $\to$ Type Validation $\to$ Atomic State Update (Apply Bounded Limit) $\to$ Rendering

## 🚀 Usage Workflow (Activation Sequence)
1. **Setup**: Install virtualization library (e.g., `npm install react-window`). Configure `tailwind.config.js` based on `EMG` style constants.
2. **Initialization**: Initialize the global state store using the **Zustand** pattern derived from `WIRE_ENTROPY`.
3. **Ingestion**: Agents must pass events through the sanitization pipeline *before* calling the atomic state setter.
4. **Deployment**: Integrate `<EvolutionLog />` within the primary application shell, ensuring state subscription is optimized via `React.memo`.
