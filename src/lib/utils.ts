/**
 * src/lib/utils.ts
 * @file Utility functions providing shared, reliable building blocks for the application.
 * @module utils
 * @description Core utility functions, notably 'cn', for deterministic class merging (Tailwind CSS). This aligns with the clean contract patterns observed in advanced TypeScript stacks (e.g., ECG, loop-v2, EMG). These utilities form the foundational, immutable contract layer upon which all higher-order components (HOCs) and business logic reside.
 * @author DARLEK CANN (Supreme Code Evolution Controller)
 * @dependency clsx
 * @dependency tailwind-merge
 */
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/**
 * Merges an array of class names using clsx and resolves potential CSS conflicts using twMerge.
 * This function guarantees deterministic styling, preventing overrides and ensuring component integrity across the application.
 * Adheres strictly to high-quality standards derived from resilient, enterprise-grade component libraries and type contracts.
 * 
 * @param inputs Array of ClassValue arguments (strings or arrays of strings).
 * @returns A string containing the merged and conflict-resolved CSS classes.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatTime(date: Date | string | number = new Date()): string {
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? '00:00:00' : d.toTimeString().slice(0, 8);
}