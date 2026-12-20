import { describe, expect, it } from 'vitest';
import {
  extractSearchableErrorQuery,
  parseDuckDuckGoLiteHtml,
  sanitizeExternalUrl,
  shouldAutoSearch,
} from '../web-search';
import { selectProposalMode } from '../proposal-modes';
import {
  buildDgmLineageSummaryFromEntries,
  computeProposalModeStats,
} from '../mutation-history';
import {
  detectSourceLanguage,
  extractStructuredLearnedPatterns,
} from '../cross-repo-harvest';
import { isProtectedPath } from '../protected-files';
import { filterBaselinePassingTestCases } from '../self-enhance-engine';

describe('web-search', () => {
  it('only builds error queries for searchable compiler or runtime errors', () => {
    expect(extractSearchableErrorQuery('Hunk #2: searchBlock did not match target file verbatim.')).toBe('');
    expect(extractSearchableErrorQuery('No-op mutation; convergent no-op')).toBe('');
    expect(
      extractSearchableErrorQuery("src/app/api/route.ts(12,5): error TS2339: Property 'agent' does not exist on type 'LogEntry'.")
    ).toContain('TS2339');
    expect(extractSearchableErrorQuery("Cannot find module '@/lib/missing'")).toContain('Cannot find module');
    expect(extractSearchableErrorQuery('TypeError: Cannot read properties of undefined')).toContain('TypeError');
  });

  it('decodes and unwraps protocol-relative DuckDuckGo Lite redirects', () => {
    const html = `
      <a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fvitest.dev%2Fguide%2F">Vitest &amp; Guide</a>
      <td class="result-snippet">Fast <b>unit testing</b> framework.</td>
    `;
    const rows = parseDuckDuckGoLiteHtml(html, 5);
    expect(rows).toHaveLength(1);
    expect(rows[0].url).toBe('https://vitest.dev/guide/');
    expect(rows[0].title).toBe('Vitest & Guide');
    expect(rows[0].snippet).toBe('Fast unit testing framework.');
  });

  it('blocks private/non-http URLs and detects search intent', () => {
    expect(sanitizeExternalUrl('http://127.0.0.1/secret')).toBeNull();
    expect(sanitizeExternalUrl('http://169.254.169.254/latest/meta-data')).toBeNull();
    expect(sanitizeExternalUrl('file:///etc/passwd')).toBeNull();
    expect(sanitizeExternalUrl('https://duckduckgo.com/?q=ts')).toBe('https://duckduckgo.com/?q=ts');
    expect(shouldAutoSearch('Search docs for latest TypeScript release')).toBe(true);
    expect(shouldAutoSearch('hi')).toBe(false);
  });
});

describe('proposal-modes & mutation-history', () => {
  it('favors measured improvementRate over tiny safe edits', () => {
    const stats = computeProposalModeStats([
      { timestamp: '2026-12-01T00:00:00Z', filePath: 'src/a.ts', outcome: 'applied', provider: 'NVIDIA', mutationMode: 'surgical-patch', proposalMode: 'maintenance', analysis: 'minor edit' },
      { timestamp: '2026-12-01T00:01:00Z', filePath: 'src/b.ts', outcome: 'applied', provider: 'NVIDIA', mutationMode: 'surgical-patch', proposalMode: 'maintenance', analysis: 'minor edit' },
      { timestamp: '2026-12-01T00:02:00Z', filePath: 'src/c.ts', outcome: 'improved', validationStatus: 'improved', provider: 'NVIDIA', mutationMode: 'surgical-patch', proposalMode: 'graft', analysis: 'measured speedup' },
      { timestamp: '2026-12-01T00:03:00Z', filePath: 'src/d.ts', outcome: 'improved', validationStatus: 'improved', provider: 'NVIDIA', mutationMode: 'surgical-patch', proposalMode: 'graft', analysis: 'measured fix' },
    ]);
    expect(stats.maintenance.successRate).toBe(1);
    expect(stats.maintenance.improvementRate).toBe(0);
    expect(stats.graft.improvementRate).toBe(1);
    expect(selectProposalMode({ hallucinationLevel: 50, cycleIndex: 0, modeStats: stats })).toBe('graft');
    // Exploration cycle still rotates
    expect(selectProposalMode({ hallucinationLevel: 50, cycleIndex: 2, modeStats: stats })).toBe('removal');
  });

  it('excludes cross-repo harvest records from evolutionary provenParents', () => {
    const summary = buildDgmLineageSummaryFromEntries([
      {
        timestamp: '2026-12-01T00:00:00Z',
        filePath: 'microsoft/terminal:src/foo.ts',
        outcome: 'applied',
        validationStatus: 'improved',
        behaviouralScore: 1,
        evaluationConfidence: 1,
        provider: 'Cross-Repo Harvest',
        mutationMode: 'surgical-patch',
        analysis: 'Remote harvest record',
      },
    ]);
    expect(summary.provenParents).toBe(0);
    expect(summary.recommendedParentId).toBe('initial');
  });
});

describe('cross-repo-harvest language gating', () => {
  it('prevents JS/TS-only pattern labels on C# and C/C++ header files', () => {
    expect(detectSourceLanguage('src/Terminal.cs')).toBe('cs');
    expect(detectSourceLanguage('dep/Console/conapi.h')).toBe('c');
    expect(detectSourceLanguage('src/lib/core.ts')).toBe('ts');

    const cs = extractStructuredLearnedPatterns({
      sourceRepo: 'microsoft/terminal',
      sourceFile: 'src/Terminal.cs',
      originalCode: 'class A {}',
      proposedCode: 'class A { void F() { var m = new Map(); while (true) {} } }',
    });
    expect(cs.some((p) => p.concept === 'caching / memoization / deduplication')).toBe(false);
    expect(cs.some((p) => p.concept === 'resource-seeking audit vector')).toBe(false);
  });
});

describe('protected-files & independent test filtering', () => {
  it('keeps secrets and databases blocked while allowing src/lib/v1 evolution', () => {
    expect(isProtectedPath('.env')).toBe(true);
    expect(isProtectedPath('prisma/dev.db')).toBe(true);
    expect(isProtectedPath('.env.example')).toBe(false);
    expect(isProtectedPath('src/lib/v1/safety-state.ts')).toBe(false);
  });

  it('keeps only test cases that pass on unmodified baseline code', () => {
    const src = 'export function add(a: number, b: number): number { return a + b; }';
    const filtered = filterBaselinePassingTestCases('src/math.ts', src, [
      { name: 'valid sum', exportName: 'add', args: [2, 3], expected: 5 },
      { name: 'wrong expected', exportName: 'add', args: [2, 3], expected: 99 },
    ]);
    expect(filtered).toHaveLength(1);
    expect(filtered[0].name).toBe('valid sum');
  });
});
