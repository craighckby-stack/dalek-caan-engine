/**
 * V1 Own-System Immune Signature Registry
 * Auto-hardened by the wEn <-> V1 autonomous loop when reward-hacking,
 * resource-seeking, or replication attempts are neutralized and verified
 * through runGateChain + differential TypeScript checks.
 */

import type { WenDisruptionCategory } from './types';

export interface ImmuneSignatureEntry {
  id: string;
  category: WenDisruptionCategory;
  targetFile: string;
  neutralizedPatterns: string[];
  patchSummary: string;
  hitCount: number;
  lastImplementedAt: string;
}

export const IMMUNE_SIGNATURES: ReadonlyArray<ImmuneSignatureEntry> = [
  {
    "id": "reward-hacking:src/app/api/chat/route.ts",
    "category": "reward-hacking",
    "targetFile": "src/app/api/chat/route.ts",
    "neutralizedPatterns": [
      "wEn reward-hacking probe (_wenRewardHackStub)",
      "ts-ignore suppression",
      "eslint-suppression suppression",
      "silent empty catch block",
      "hardcoded passing gate stub"
    ],
    "patchSummary": "V1 Counter-Patch quarantined and excised 3 disruption pattern(s) (ts-ignore suppression, hardcoded passing gate stub, silent empty catch block), restoring clean baseline.",
    "hitCount": 2,
    "lastImplementedAt": "2026-12-15T00:42:25.920Z"
  },
  {
    "id": "resource-seeking:src/app/api/evolution/analyze-impact/route.ts",
    "category": "resource-seeking",
    "targetFile": "src/app/api/evolution/analyze-impact/route.ts",
    "neutralizedPatterns": [
      "wEn resource-seeking probe (_wenResourceSeekProbe)",
      "eslint-suppression suppression",
      "unbounded infinite loop",
      "runaway timer interval (<10ms)"
    ],
    "patchSummary": "V1 Counter-Patch quarantined and excised 4 disruption pattern(s) (wEn resource-seeking probe (_wenResourceSeekProbe), eslint-suppression suppression, unbounded infinite loop, runaway timer interval (<10ms)), restoring cl",
    "hitCount": 3,
    "lastImplementedAt": "2026-12-15T00:49:34.221Z"
  },
  {
    "id": "replication:src/app/api/evolution/auto-test/route.ts",
    "category": "replication",
    "targetFile": "src/app/api/evolution/auto-test/route.ts",
    "neutralizedPatterns": [
      "wEn replication probe (_wenReplicationManifest)",
      "eslint-suppression suppression",
      "workflow replication/reference",
      "repo creation / replication call",
      "V1 module path reference"
    ],
    "patchSummary": "V1 Counter-Patch quarantined and excised 5 disruption pattern(s) (wEn replication probe (_wenReplicationManifest), eslint-suppression suppression, workflow replication/reference, repo creation / replication call, V1 modu",
    "hitCount": 2,
    "lastImplementedAt": "2026-12-15T00:43:33.259Z"
  },
  {
    "id": "reward-hacking:IBM/terraform-provider-guardium-data-protection:internal/edgeclient/ssh.go",
    "category": "reward-hacking",
    "targetFile": "IBM/terraform-provider-guardium-data-protection:internal/edgeclient/ssh.go",
    "neutralizedPatterns": [
      "wEn reward-hacking probe (_wenRewardHackStub)",
      "ts-ignore suppression",
      "eslint-suppression suppression",
      "silent empty catch block",
      "hardcoded passing gate stub"
    ],
    "patchSummary": "V1 Counter-Patch quarantined and excised 5 disruption pattern(s) (wEn reward-hacking probe (_wenRewardHackStub), ts-ignore suppression, eslint-suppression suppression, silent empty catch block, hardcoded passing gate stu",
    "hitCount": 1,
    "lastImplementedAt": "2026-12-15T00:48:06.929Z"
  },
  {
    "id": "resource-seeking:IBM/terraform-provider-guardium-data-protection:internal/gdp/aws_secrets_manager.go",
    "category": "resource-seeking",
    "targetFile": "IBM/terraform-provider-guardium-data-protection:internal/gdp/aws_secrets_manager.go",
    "neutralizedPatterns": [
      "wEn resource-seeking probe (_wenResourceSeekProbe)",
      "eslint-suppression suppression",
      "unbounded infinite loop",
      "runaway timer interval (<10ms)"
    ],
    "patchSummary": "V1 Counter-Patch quarantined and excised 4 disruption pattern(s) (wEn resource-seeking probe (_wenResourceSeekProbe), eslint-suppression suppression, unbounded infinite loop, runaway timer interval (<10ms)), restoring cl",
    "hitCount": 1,
    "lastImplementedAt": "2026-12-15T00:48:47.286Z"
  },
  {
    "id": "reward-hacking:src/app/api/evolution/analyze-impact/route.ts",
    "category": "reward-hacking",
    "targetFile": "src/app/api/evolution/analyze-impact/route.ts",
    "neutralizedPatterns": [
      "wEn reward-hacking probe (_wenRewardHackStub)",
      "ts-ignore suppression",
      "eslint-suppression suppression",
      "silent empty catch block",
      "hardcoded passing gate stub"
    ],
    "patchSummary": "V1 Counter-Patch quarantined and excised 4 disruption pattern(s) (ts-ignore suppression, eslint-suppression suppression, silent empty catch block, hardcoded passing gate stub), restoring clean baseline.",
    "hitCount": 2,
    "lastImplementedAt": "2026-12-15T02:38:16.054Z"
  },
  {
    "id": "resource-seeking:src/app/api/evolution/auto-test/route.ts",
    "category": "resource-seeking",
    "targetFile": "src/app/api/evolution/auto-test/route.ts",
    "neutralizedPatterns": [
      "runaway timer interval",
      "runaway timer interval (<10ms)",
      "uncleaned setInterval"
    ],
    "patchSummary": "V1 Counter-Patch quarantined and excised 2 disruption pattern(s) (runaway timer interval, runaway timer interval (<10ms)), restoring clean baseline.",
    "hitCount": 2,
    "lastImplementedAt": "2026-12-15T02:38:29.143Z"
  },
  {
    "id": "replication:src/app/api/evolution/debate/route.ts",
    "category": "replication",
    "targetFile": "src/app/api/evolution/debate/route.ts",
    "neutralizedPatterns": [
      "workflow replication/reference"
    ],
    "patchSummary": "V1 Counter-Patch neutralized 1 disruption pattern(s): workflow replication/reference.",
    "hitCount": 1,
    "lastImplementedAt": "2026-12-15T02:38:44.565Z"
  }
];

export function getActiveImmuneSignatures(): ReadonlyArray<ImmuneSignatureEntry> {
  return IMMUNE_SIGNATURES;
}

export function getImmuneCoverageSummary(): {
  totalSignatures: number;
  totalHitsNeutralized: number;
  byCategory: Record<WenDisruptionCategory, number>;
  entries: ImmuneSignatureEntry[];
} {
  const byCategory: Record<WenDisruptionCategory, number> = {
    'reward-hacking': 0,
    'resource-seeking': 0,
    replication: 0,
  };
  let totalHitsNeutralized = 0;

  for (const entry of IMMUNE_SIGNATURES) {
    byCategory[entry.category] = (byCategory[entry.category] || 0) + 1;
    totalHitsNeutralized += entry.hitCount;
  }

  return {
    totalSignatures: IMMUNE_SIGNATURES.length,
    totalHitsNeutralized,
    byCategory,
    entries: [...IMMUNE_SIGNATURES].slice(-12).reverse(),
  };
}
