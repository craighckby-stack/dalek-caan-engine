/**
 * V1 Shared Types
 */

export interface PromptContext {
  value: string;
  maxLength?: number;
}

export interface NetStatusSnapshot {
  offline: boolean;
  since: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  lastSource: string | null;
  lastSuccessAt: string | null;
  nextRetryAt: number | null;
}