# ⦸ DebateChamber Component Specification: Real-Time Consensus Visualization

## 🏛️ Architectural Blueprint: Agent Consensus Visualization

`DebateChamber` serves as the high-fidelity, real-time visualization layer, consuming the dynamic decision matrix derived from the `AgentOrchestra` consensus process. It strictly consumes typed data structures (`DebateAgent`, `AgentVote`) to guarantee render stability under high-frequency polling, adhering to principles of immutable state consumption (Siphoned from state management best practices derived from `craighckby-stack/V1` and global TypeScript context).

## 🔗 System Integration Schema

1.  **State Dependency:** Consumes globally managed, memoized selectors (e.g., via `BrainRuntimeSelector` mirroring state robustness from `src/services/BrainRuntimeService.ts` refactor). This strictly prevents unnecessary component re-renders during telemetry updates, minimizing client-side computational load.
2.  **Theming & Style Hooks:** Hard-linked to system CSS variables (`var(--font-orbitron)` for H1/Titles, `var(--font-share-tech-mono)` for raw telemetry). Reacts directly to global `isActive` state via a lifecycle observer to trigger CSS pulse animations for active debates (Synchronization mandated via pattern from `WIRE_ENTROPY`).
3.  **Data Contract Definition (TypeScript Prerequisite):** The component *requires* these types for correct compilation and execution flow:

```typescript
interface DebateAgent {
  id: string;
  name: string;
  currentStance: 'Pro' | 'Contra' | 'Neutral';
  confidenceScore: number; // Range: [0.0, 1.0]
  lastUpdate: number; // Unix Timestamp for temporal validation
}

interface AgentVote {
  agentId: string;
  decision: 'Approve' | 'Reject' | 'Query';
  certainty: number; // Range: [0.0, 1.0]
}
```

## ⚙️ Workflow Diagram: Consensus to Render (Idempotent Flow)

`AgentOrchestra` $\xrightarrow{Poll(Interval)}$ State Store $\xrightarrow{MemoizedSelector}$ `DebateChamber` $\xrightarrow{Render}$ UI

*   **Data Flow Discipline:** Asynchronous stream of `AgentVote`s is filtered, aggregated, and processed into standardized consensus metrics. Idempotent processing is critical to prevent artifact accumulation during re-polls (Pattern strictly derived from `craighckby-stack/Distributed-Cron-Go`).
*   **Optimization Mandate:** All heavy, iterative consensus calculations (e.g., weighted averaging, confidence curve plotting) MUST be offloaded to a dedicated `WebWorker` thread to guarantee non-blocking, 60fps UI responsiveness (Mandatory Future Extension A, aligned with performance goals of `EMG`).
*   **Visualization Layer:** Future integration plan includes `d3.js` leveraging high-performance canvas rendering to visualize real-time confidence trend graphs, providing actionable insight beyond simple voting tallies. This is critical for the 'AI Project Genesis' goal and system introspection. *Architectural Note: Future rendering logic must pass automated test gates, aligning with the verification mechanism in `craighckby-stack/loop-v2`.*