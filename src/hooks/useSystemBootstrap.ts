/**
 * useSystemBootstrap.ts
 * @file Manages the application's initialization lifecycle by synchronously monitoring the 'system-ready' event on the global scope.
 * @module Provides a purely reactive boolean state indicating system readiness. Guarantees deterministic cleanup of all event listeners upon hook unmount to achieve absolute zero memory leakage.
 * @architecture Siphon Pattern: Employs bounded, predictable execution scope derived from craighckby-stack/V1.
 * @dependency Assumes a global event dispatch mechanism exists on the browser environment (window).
 * @siphonContext System State Provider, analogous to state enforcement within useQuantumState.ts.
 */
import { useEffect, useState } from 'react';

type SystemReadyHandler = (event: Event) => void;

/**
 * Custom hook to track global system readiness.
 * @returns {boolean} True when the 'system-ready' event has been received via the window object, false otherwise.
 */
export const useSystemBootstrap = (): boolean => {
  const [isReady, setIsReady] = useState<boolean>(false);

  useEffect(() => {
    // Handler defined internally to guarantee correct closure capture for both invocation and removal.
    const handleReady: SystemReadyHandler = () => {
      setIsReady(true);
    };

    // Architectural Gate: Ensure execution only occurs in a client (DOM) environment for SSR safety.
    if (typeof window !== 'undefined' && window instanceof Window) {
      const eventName = 'system-ready';

      // Robust Listener Attachment
      if (typeof window.addEventListener === 'function') {
        window.addEventListener(eventName, handleReady);

        // CRITICAL: Return cleanup function for deterministic teardown, preventing memory leaks.
        return () => {
          window.removeEventListener(eventName, handleReady);
        };
      } else {
        // Safety fallback if the Window object is present but lacks standard event APIs
        console.warn("SystemBootstrap: window object lacks add/removeEventListener.");
      }
    }

    // Inert behavior in non-browser environments (SSR/Test environments).
  }, []); // Dependency array is empty; lifecycle is dictated solely by mount/unmount.

  return isReady;
};
