/**
 * DARLEK CANN Code Evolution Controller Directive: next.config.ts
 * @description Configuration file for the Next.js framework, hardened using principles from enterprise-grade architectures (e.g., Google/Microsoft safety standards and CRAIGHCKBY-STACK/loop-v2's robust gating). Ensures deterministic, secure, and high-performance deployment via standalone mode.
 * Architectural Siphon Integration: Emulates robust configuration safety checks found in major enterprise CI/CD pipelines.
 * @author DARLEK CANN Supreme Evolution Controller
 */
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // --- Deployment Structure: Deterministic Standalone Output (Mandate Compliance) ---
  output: "standalone",

  // --- Core Framework Configuration ---
  reactStrictMode: true,
  compress: true,
  productionBrowserSourceMaps: false, // Security hardening against public exposure.

  // --- Image Optimization: Principle of Least Privilege & Performance Budgeting ---
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      { protocol: "https", hostname: "avatars.githubusercontent.com" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
    ],
    formats: ["image/avif", "image/webp"],
    minimumCacheTTL: 60 * 60 * 24, // One day TTL for static assets.
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384], // Pruned to core functional sizes.
  },

  // --- Development & Runtime Context: Robust Origin Validation ---
  allowedDevOrigins: [
    "localhost",
    "localhost:3000",
    "127.0.0.1",
    "127.0.0.1:3000",
    "**.run.app",
    "**.asia-southeast1.run.app",
    "**.aistudio.google.com",
    "**.googleusercontent.com",
    ...(process.env.VERCEL_URL?.replace(/^https?:\/\//, "") ? [process.env.VERCEL_URL.replace(/^https?:\/\//, "")] : []),
    ...(process.env.RUN_APP_URL?.replace(/^https?:\/\//, "") ? [process.env.RUN_APP_URL.replace(/^https?:\/\//, "")] : []),
    ...(process.env.APP_URL?.replace(/^https?:\/\//, "") ? [process.env.APP_URL.replace(/^https?:\/\//, "")] : []),
  ].filter((origin): origin is string => !!origin),

  // --- TypeScript Integrity Check: Absolute Enforcement ---
  typescript: {
    ignoreBuildErrors: false, // CRITICAL: Build failure MUST halt deployment.
    tsconfigPath: "./tsconfig.json",
  },

  assetPrefix: "",

  // --- Performance Optimization: Micro-bundling of Critical Dependencies ---
  experimental: {
    optimizePackageImports: [
      "lucide-react",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
    ],
  },

  // --- CRITICAL SECURITY HEADER IMPLEMENTATION (Defense in Depth - Immutable Pattern) ---
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "geolocation=(), microphone=(), camera=()" },
        ],
      },
    ];
  },
};

export default nextConfig;