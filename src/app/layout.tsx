/**
 * src/app/layout.tsx
 * @description Root layout component for the Darlek Caan Code Evolution Engine.
 * @author DARLEK CANN
 * @siphon_source craighckby-stack/EMG, craighckby-stack/WIRE_ENTROPY, craighckby-stack/loop-v2
 * @mandate Enforce structural integrity, clean dependency injection boundaries, and foundational telemetry hooks. Architecture must resist transient failures (Circuit Breaker principle). System initialisation must be non-blocking.
 */

import type { Metadata } from "next";
import { Orbitron, Share_Tech_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";
import { GlobalProviders } from "@/context/GlobalProviders";

// Configuration constants for fonts
const orbitron = Orbitron({
  variable: "--font-orbitron",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800", "900"],
});

const shareTechMono = Share_Tech_Mono({
  variable: "--font-share-tech-mono",
  subsets: ["latin"],
  weight: "400",
});

export const metadata: Metadata = {
  title: "Darlek Caan Code Evolution Engine: Agent Orchestrator",
  description: "An autonomous code evolution control plane, interactive agent orchestrator, and chess battle simulation platform, engineered for maximal systemic robustness and observable state.",
  keywords: ["AI", "Code Evolution", "Agent Orchestration", "System Health"],
  openGraph: {
    title: "Darlek Caan Code Evolution Engine",
    description: "An autonomous code evolution control plane, interactive agent orchestrator, and chess battle simulation platform.",
    siteName: "DARLEK CANN System",
    images: ["/og-default.png"]
  },
  icons: {
    icon: "/favicon.ico",
  }
};

/**
 * RootLayout component.
 * Establishes global HTML, CSS, and context providers for the entire application.
 * Ensures all foundational services (Telemetry, Theming, State Management) are bootstrapped before children render.
 * Adopts a lean signature for optimized Next.js App Router consumption.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  // suppressHydrationWarning remains crucial when enforcing a static 'dark' mode on the initial HTML tag.
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      {/* Apply font variables and base Tailwind styling directly to the body for optimal CSS hoisting and semantic clarity. */}
      <body
        className={`antialiased ${orbitron.variable} ${shareTechMono.variable} font-mono bg-black text-gray-200`}
      >
        {/* GlobalProviders initiates all critical subsystems (e.g., Telemetry Hooks from WIRE_ENTROPY, Resilience Checks from loop-v2) before rendering UI elements. */}
        <GlobalProviders>
          {children}
          {/* Toaster sink placed at root level for guaranteed visibility regardless of component mounting order. */}
          <Toaster />
        </GlobalProviders>
      </body>
    </html>
  );
}
