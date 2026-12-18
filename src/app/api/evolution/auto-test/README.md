# ⚙️ Autonomous Evolution Test Suite (`/api/evolution/auto-test`)

This module serves as the validation and testing harness for the entire autonomous code evolution pipeline (e.g., `craighckby-stack/V1`, `craighckby-stack/Huxley-Singularity-Loop-`, `craighckby-stack/loop-v2`). It ensures that all applied mutations maintain functional integrity, adhere to performance standards, and do not compromise system observability. It functions as a safety circuit breaker before any code deployment.

## 🧩 Architectural Blueprint: Gated Validation

This suite operates as a series of gated validators before mutation deployment. It mirrors the robust gate mechanisms found in advanced CI/CD systems, enforcing strict contract adherence. Integration is guided by patterns synthesized from enterprise repositories (e.g., Microsoft/vscode robustness, distributed tracing from `craighckby-stack/Distributed-Cron-Go`) and localized loop control (`loop-v2`).

**Workflow Stages (Sequential Execution):**
1. **Pre-Flight Check:** Environment readiness, dependency integrity verification (e.g., $\text{Node.js} \ge 18$, required environment variables set).
2. **Gate Validation:** Unit/Integration testing against pre-defined quality criteria (Syntax, Security, Performance). Must pass all configured gates.
3. **Mutation Injection:** Applying changes, strictly conditioned by Circuit Breaker state (Closed/Half-Open) as managed by the core evolution engine.
4. **Post-Mutation Validation:** Functional and stress testing against baseline invariants derived from repository test suites.
5. **Telemetry Emission:** Reporting metrics via `/api/metrics` to centralized observability stack (Prometheus/Grafana equivalent).

## 🚀 Usage & Integration Contract

**Endpoint:** `POST /api/evolution/auto-test`
**Requires:** `Content-Type: application/json`, `Authorization: Bearer <JWT>`

**Request Body Schema (RFC 8259 JSON adherence):**
```json
{
  "targetRepoId": "string",
  "candidateMutations": [
    {"mutationId": "string", "payload": "string"}
  ],
  "validationFlags": {"strict": "boolean"}
}
```

**Integration Schema:**
1. Initialize core mutation service and verify Circuit Breaker state availability via defined health endpoint.
2. Invoke endpoint strictly conforming to the defined contract (POST method required).
3. Monitor `/api/metrics` for detailed gate pass/fail distribution and circuit breaker state transitions, linking to centralized monitoring.

## 🛡️ Operational Constraints & Safety Guardrails

*   **Max Validation Size:** 1MB per mutation set.
*   **Timeout Limit:** 30 seconds per complete validation cycle.
*   **Resource Tracking:** Memory usage tracked via `process.memoryUsage()` for hard resource bounding (Siphoned from high-reliability system patterns).
*   **Security Lockdown:** Execution strictly prohibits `eval()`, `new Function()`, `dangerouslySetInnerHTML`, `document.write`, and any `process.env` exfiltration attempts. (Hardened by design pattern from `EMG` and `Git-Secret-PII-Sanitizer`).

## 📊 Monitoring & Observability

Metrics are exposed via the dedicated `/api/metrics` endpoint, tracking:
*   Gate Pass/Fail Rates (Aggregated & Per-Gate)
*   Average Validation Time ($\text{p}50, \text{p}95$)
*   Failure Distribution (by validator type: Syntax, Security, Performance, Logic)
*   Circuit Breaker State Transitions ($	ext{Open} \to \text{Half-Open} \to \text{Closed}$)

## ✅ Testing Strategy (Critical Requirement)

1. **Unit Tests:** For every individual gate validator (e.g., syntactic correctness, bound enforcement).
2. **Integration Tests:** Covering the full pipeline flow from input receipt to telemetry emission.
3. **Mutation Injection Stress Tests:** Valid and invalid payload reception/processing.
4. **Circuit Breaker State Exhaustion Testing:** Ensuring graceful transition and recovery.
5. **Performance Benchmarks:** Load testing under controlled resource constraints.

## 📜 Changelog

### v1.2.0
- Integrated formal circuit breaker pattern for mutation gating (Modeled after `loop-v2`).
- Formalized telemetry framework integration via strict contract definition.
- Refined and hardened security validation rule set based on advanced sanitization principles (Mirroring `Git-Secret-PII-Sanitizer`).

### v1.1.0
- Initial CoherenceGate implementation.
- Basic syntax and security validation gates established.
- Established initial REST API endpoint structure with preliminary error handling.

### v1.0.0
- Foundational gate architecture release. Initial implementation verified against local test scaffolding (`scripts/verify-v1-audit.ts`).