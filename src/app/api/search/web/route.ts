import { NextRequest, NextResponse } from 'next/server';
import {
  autoSearchWeb,
  type WebSearchSource,
} from '@/lib/v1/web-search';
import { assertRouteCooldown } from '@/lib/v1/route-cooldown';

const ALLOWED_SOURCES = new Set<WebSearchSource>([
  'duckduckgo',
  'wikipedia',
  'github',
  'stackoverflow',
  'hackernews',
]);

export async function POST(req: NextRequest) {
  const cd = assertRouteCooldown('/api/search/web', 800);
  if (!cd.ok) {
    return NextResponse.json(
      { success: false, error: `Search rate limit active; retry in ${cd.retryAfterSec}s.` },
      { status: 429, headers: { 'Retry-After': String(cd.retryAfterSec) } }
    );
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ success: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const { query, maxResults, sources } = body as Record<string, unknown>;
  if (typeof query !== 'string' || query.trim().length < 3) {
    return NextResponse.json(
      { success: false, error: 'query must be a string with at least 3 characters.' },
      { status: 400 }
    );
  }

  const validSources = Array.isArray(sources)
    ? sources.filter((s): s is WebSearchSource => typeof s === 'string' && ALLOWED_SOURCES.has(s as WebSearchSource))
    : undefined;

  const limit =
    typeof maxResults === 'number' && Number.isFinite(maxResults)
      ? Math.max(1, Math.min(12, Math.floor(maxResults)))
      : 6;

  const results = await autoSearchWeb(query.trim(), {
    maxResults: limit,
    sources: validSources && validSources.length > 0 ? validSources : undefined,
  });

  return NextResponse.json({
    success: true,
    query: query.trim(),
    count: results.length,
    sourcesQueried: validSources && validSources.length > 0 ? validSources : Array.from(ALLOWED_SOURCES),
    results,
  });
}
