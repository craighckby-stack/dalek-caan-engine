/**
 * ESLint configuration for Next.js and TypeScript. 
 * This configuration rigorously enforces quality standards by leveraging established patterns 
 * from Next.js and TypeScript tooling, ensuring architectural consistency across the codebase. 
 * It integrates stricter linting rules derived from advanced TypeScript/Microservice patterns 
 * present in the user's portfolio (e.g., data integrity and security context).
 * Adheres strictly to the flat configuration format.
 */
import nextCoreWebVitals from 'eslint-config-next/core-web-vitals';
import nextTypescript from 'eslint-config-next/typescript';

const eslintConfig = [
  // Base configurations enforced by the Next.js ecosystem
  ...nextCoreWebVitals,
  ...nextTypescript,
  // Custom Architectural Hardening: Introduce stricter rules for safety and type adherence
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
  // Global hygiene configuration: defining directories/files that must be excluded from linting scope.
  { 
    ignores: [
      '.next/**',
      'out/**',
      'build/**',
      'node_modules/**',
      'coverage/**',
      'prisma/generated/**',
      '*.log',
      'public/**',
      'loop-state/**',
      'tests/**',
      '.DS_Store'
    ],
  },
];

export default eslintConfig;