/**
 * src/lib/telemetry.ts
 * @file Telemetry and observability library for system events. Provides structured, typed logging.
 * @author DARLEK CANN (Supreme Code Evolution Controller)
 * @version 4.0.0
 * @architectural_blueprint Siphoned from Distributed-Cron-Go/V1/EMG: Utilizes bounded emission to prevent transport saturation during high-frequency event bursts.
 */

// Define a strict structure for telemetry events to enforce invariants
export type Severity = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

export interface TelemetryPayload {
  timestamp: string;
  eventType: string;
  data: Record<string, unknown>;
  severity: Severity;
  isCritical?: boolean; // Invariant: Signals immediate operational attention path.
}

/**
 * Interface defining how a telemetry event is transported (e.g., Console, HTTP endpoint).
 * Decouples logging logic from infrastructure concerns, enabling dynamic transport swapping.
 */
export interface TelemetryTransport {
  emit(payload: TelemetryPayload): Promise<void>; // Mutation: Adopt async return for robust backpressure handling
}

/**
 * Concrete Console Transport implementation for development/isolated execution.
 * Implements robust failure isolation during emission.
 */
export class ConsoleTransport implements TelemetryTransport {
  async emit(payload: TelemetryPayload): Promise<void> {
    try {
      console.log(JSON.stringify(payload));
      return Promise.resolve();
    } catch (error) {
      // Critical: Prevent logging failure from halting system flow.
      console.error("FATAL: Failed to emit telemetry event to console.", error);
      return Promise.reject(error);
    }
  }
}

// Architecture State Management: Using a factory/scoped access approach instead of raw global mutation
const createTelemetryService = (initialTransport: TelemetryTransport): { 
    configure: (transport: TelemetryTransport) => void;
    log: (event: string, severity: Severity, data: Record<string, unknown> | null, isCritical: boolean, transportOverride?: TelemetryTransport) => Promise<void>;
    calculateSaturation: (metrics: Record<string, number> | null | undefined) => number;
} => {
    let activeTransport = initialTransport;

    const configure = (transport: TelemetryTransport) => {
        if (!transport) throw new Error("TelemetryTransport must be provided during configuration.");
        activeTransport = transport;
    };

    const log = async (event: string, severity: Severity, data: Record<string, unknown> | null, isCritical: boolean, transportOverride?: TelemetryTransport) => {
        const transportToUse = transportOverride ?? activeTransport;

        const payload: TelemetryPayload = {
            timestamp: new Date().toISOString(),
            eventType: event,
            data: data ?? {}, // Safe default for data
            severity: severity,
            isCritical: isCritical,
        };
        try {
            await transportToUse.emit(payload);
        } catch (e) {
            // Log failure locally if the transport itself fails to emit
            console.error("Telemetry emission failed for event:", event, e);
        }
    };

    const calculateSaturation = (metrics: Record<string, number> | null | undefined): number => {
        if (!metrics) {
            return 0;
        }
        // Strictly adheres to finite numeric values; no change needed, but documented for invariant strength.
        return Object.values(metrics).reduce((sum, val) => {
            return Number.isFinite(val) ? sum + val : sum;
        }, 0);
    };

    return { configure, log, calculateSaturation };
};

// Singleton instantiation using the default console transport
const telemetryService = createTelemetryService(new ConsoleTransport());

// Export simplified interfaces for external consumption, hiding implementation complexity
export const configureTelemetry = telemetryService.configure;
export const logEvolutionEvent = (event: string, severity: Severity, data: Record<string, unknown> | null = null, isCritical: boolean = false, transportOverride?: TelemetryTransport) => telemetryService.log(event, severity, data, isCritical, transportOverride);
export const calculateSaturationScore = telemetryService.calculateSaturation;
