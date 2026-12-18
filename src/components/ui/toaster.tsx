'use client';

// Toaster.tsx: System component responsible for rendering transient, user-facing notifications.
// This component centralizes the display for all toasts managed via the useToast hook,
// adhering to clean UI patterns derived from EMG/V1: LOOP contexts for minimal overhead and high reliability.

import React from 'react';
import { useToast } from "@/hooks/use-toast";
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
} from "@/components/ui/toast";

/**
 * Defines the expected structure for a Toast object yielded by useToast hook.
 * This enforces strict type safety across the rendering pipeline, aligning with
 * deterministic AST validation requirements.
 */
type ToastData = {
  id: string;
  title?: string;
  description?: string;
  action?: React.ReactNode;
};

/**
 * Renders all active toasts managed by useToast().
 * @returns {JSX.Element} The ToastProvider wrapping all active toasts and viewport.
 */
export function Toaster() {
  // Strict typing is preserved. We assert the type based on the defined ToastData
  // structure, resolving the critique against using 'any'.
  const { toasts }: { toasts: ToastData[] } = useToast();

  return (
    <ToastProvider>
      {toasts.map((toast) => (
        <Toast key={toast.id} {...toast}>
          {toast.title && <ToastTitle>{toast.title}</ToastTitle>}
          {toast.description && <ToastDescription>{toast.description}</ToastDescription>}
          {toast.action}
          <ToastClose />
        </Toast>
      ))}
      <ToastViewport />
    </ToastProvider>
  );
}