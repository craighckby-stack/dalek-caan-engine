/**
 * V1 Multi-Source Auto Web Search Engine (Zero-Key)
 * Provides bounded, SSRF-safe, cached web lookup across:
 *   1. DuckDuckGo Instant Answer API + DuckDuckGo Lite HTML fallback
 *   2. Wikipedia Search API
 *   3. GitHub Public Repository Search API
 *   4. StackOverflow / StackExchange API
 *
 * Requires zero API keys and degrades gracefully (empty results, never throws)
 * when offline or rate-limited. All output is plain text with scrubbed control markers.
 */

import { scrubPromptContext } from './prompt-scrub';

export type WebSearchSource =
  | 'duckduckgo'
  | 'wikipedia'
  | 'github'
  | 'stackoverflow'
  | 'hackernews';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  source: WebSearchSource;
}

export interface WebSearchOptions {
  maxResults?: number;
  sources?: WebSearchSource[];
  timeoutMs?: number;
  skipCache?: boolean;
}

const DEFAULT_TIMEOUT_MS = 4500;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 60;
const USER_AGENT = 'DalekCaanEvolutionEngine/1.0 (+https://github.com/craighckby-stack/dalek-caan-engine)';

const QUERY_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'best',
  'by',
  'for',
  'from',
  'how',
  'in',
  'is',
  'of',
  'on',
  'or',
  'practice',
  'practices',
  'the',
  'to',
  'with',
]);

interface CacheEntry {
  expiresAt: number;
  results: WebSearchResult[];
}

const searchCache = new Map<string, CacheEntry>();

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number(num);
      return Number.isFinite(code) && code >= 32 && code <= 126 ? String.fromCharCode(code) : ' ';
    });
}

function stripHtmlTags(input: string): string {
  return decodeHtmlEntities(input.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function buildConciseFallbackQuery(query: string, maxTerms = 2): string {
  const tokens = query
    .replace(/[^\w\s.-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !QUERY_STOPWORDS.has(t.toLowerCase()));
  if (tokens.length === 0) return '';
  return tokens.slice(0, Math.max(1, maxTerms)).join(' ');
}

export function sanitizeExternalUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function unwrapDuckDuckGoRedirect(href: string): string {
  const cleaned = decodeHtmlEntities(href);
  const normalized = cleaned.startsWith('//') ? `https:${cleaned}` : cleaned;
  try {
    const urlObj = new URL(normalized, 'https://lite.duckduckgo.com');
    const uddg = urlObj.searchParams.get('uddg');
    if (uddg) return uddg;
    return urlObj.toString();
  } catch {
    return normalized;
  }
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, text/html;q=0.9',
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function parseDuckDuckGoLiteHtml(html: string, limit: number): WebSearchResult[] {
  if (/anomaly-modal|bots use duckduckgo|challenge-form/i.test(html)) {
    return [];
  }
  const results: WebSearchResult[] = [];
  const linkRe = /<a[^>]+class=['"][^'"]*result-link[^'"]*['"][^>]+href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRe = /<td[^>]+class=['"][^'"]*result-snippet[^'"]*['"][^>]*>([\s\S]*?)<\/td>/gi;

  const links: Array<{ url: string; title: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null && links.length < limit) {
    const resolved = sanitizeExternalUrl(unwrapDuckDuckGoRedirect(m[1]));
    const title = stripHtmlTags(m[2]).slice(0, 140);
    if (resolved && title) {
      links.push({ url: resolved, title });
    }
  }

  const snippets: string[] = [];
  while ((m = snippetRe.exec(html)) !== null && snippets.length < limit) {
    snippets.push(stripHtmlTags(m[1]).slice(0, 260));
  }

  for (let i = 0; i < links.length; i += 1) {
    results.push({
      title: links[i].title,
      url: links[i].url,
      snippet: snippets[i] || '',
      source: 'duckduckgo',
    });
  }
  return results;
}

async function queryDuckDuckGoInstantAnswer(query: string, limit: number, timeoutMs: number): Promise<WebSearchResult[]> {
  const out: WebSearchResult[] = [];
  const apiUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const res = await fetchWithTimeout(apiUrl, timeoutMs);
  if (!res.ok) return out;
  const data = (await res.json()) as {
    Heading?: string;
    AbstractText?: string;
    AbstractURL?: string;
    RelatedTopics?: Array<{ Text?: string; FirstURL?: string; Topics?: Array<{ Text?: string; FirstURL?: string }> }>;
  };
  if (data.AbstractText && data.AbstractURL) {
    const safeUrl = sanitizeExternalUrl(data.AbstractURL);
    if (safeUrl) {
      out.push({
        title: (data.Heading || query).slice(0, 140),
        url: safeUrl,
        snippet: stripHtmlTags(data.AbstractText).slice(0, 260),
        source: 'duckduckgo',
      });
    }
  }
  const topics = Array.isArray(data.RelatedTopics) ? data.RelatedTopics : [];
  for (const topic of topics) {
    if (out.length >= limit) break;
    if (topic.Text && topic.FirstURL) {
      const safeUrl = sanitizeExternalUrl(topic.FirstURL);
      if (safeUrl) {
        const cleaned = stripHtmlTags(topic.Text);
        out.push({
          title: cleaned.split(' - ')[0].slice(0, 120),
          url: safeUrl,
          snippet: cleaned.slice(0, 260),
          source: 'duckduckgo',
        });
      }
    } else if (Array.isArray(topic.Topics)) {
      for (const nested of topic.Topics) {
        if (out.length >= limit) break;
        if (nested.Text && nested.FirstURL) {
          const safeUrl = sanitizeExternalUrl(nested.FirstURL);
          if (safeUrl) {
            const cleaned = stripHtmlTags(nested.Text);
            out.push({
              title: cleaned.split(' - ')[0].slice(0, 120),
              url: safeUrl,
              snippet: cleaned.slice(0, 260),
              source: 'duckduckgo',
            });
          }
        }
      }
    }
  }
  return out;
}

async function searchDuckDuckGo(query: string, limit: number, timeoutMs: number): Promise<WebSearchResult[]> {
  const out: WebSearchResult[] = [];
  try {
    out.push(...(await queryDuckDuckGoInstantAnswer(query, limit, timeoutMs)));
    if (out.length === 0) {
      const concise = buildConciseFallbackQuery(query, 1);
      if (concise && concise.toLowerCase() !== query.toLowerCase()) {
        out.push(...(await queryDuckDuckGoInstantAnswer(concise, limit, timeoutMs)));
      }
    }
  } catch {
    // Fall through to DuckDuckGo Lite HTML fallback
  }

  if (out.length < limit) {
    try {
      const liteUrl = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}`;
      const res = await fetchWithTimeout(liteUrl, timeoutMs);
      if (res.ok) {
        const html = await res.text();
        const parsed = parseDuckDuckGoLiteHtml(html, limit - out.length);
        out.push(...parsed);
      }
    } catch {
      // Non-fatal; other sources may still return results
    }
  }

  return out.slice(0, limit);
}

async function searchWikipedia(query: string, limit: number, timeoutMs: number): Promise<WebSearchResult[]> {
  try {
    const run = async (q: string) => {
      const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&utf8=1&format=json&srlimit=${limit}`;
      const res = await fetchWithTimeout(url, timeoutMs);
      if (!res.ok) return [] as WebSearchResult[];
      const data = (await res.json()) as {
        query?: { search?: Array<{ title?: string; snippet?: string; pageid?: number }> };
      };
      const items = data.query?.search;
      if (!Array.isArray(items)) return [] as WebSearchResult[];
      return items
        .filter((item) => typeof item.title === 'string' && typeof item.pageid === 'number')
        .slice(0, limit)
        .map((item) => ({
          title: item.title!.slice(0, 140),
          url: `https://en.wikipedia.org/?curid=${item.pageid}`,
          snippet: stripHtmlTags(item.snippet || '').slice(0, 260),
          source: 'wikipedia' as const,
        }));
    };

    const primary = await run(query);
    if (primary.length > 0) return primary;
    const concise = buildConciseFallbackQuery(query, 2);
    if (concise && concise.toLowerCase() !== query.toLowerCase()) {
      return await run(concise);
    }
    return [];
  } catch {
    return [];
  }
}

async function searchGithubRepos(query: string, limit: number, timeoutMs: number): Promise<WebSearchResult[]> {
  try {
    const run = async (q: string): Promise<WebSearchResult[]> => {
      const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${limit}`;
      const res = await fetchWithTimeout(url, timeoutMs);
      if (!res.ok) return [];
      const data = (await res.json()) as {
        items?: Array<{
          full_name?: string;
          html_url?: string;
          description?: string | null;
          stargazers_count?: number;
          language?: string | null;
        }>;
      };
      const items = data.items;
      if (!Array.isArray(items)) return [];
      const out: WebSearchResult[] = [];
      for (const item of items.slice(0, limit)) {
        if (!item.full_name || !item.html_url) continue;
        const safeUrl = sanitizeExternalUrl(item.html_url);
        if (!safeUrl) continue;
        const meta = [
          item.language || 'multi-lang',
          typeof item.stargazers_count === 'number' ? `${item.stargazers_count} stars` : '',
        ]
          .filter(Boolean)
          .join(', ');
        out.push({
          title: item.full_name.slice(0, 140),
          url: safeUrl,
          snippet: `${item.description ? stripHtmlTags(item.description).slice(0, 200) : 'GitHub repository'} (${meta})`,
          source: 'github',
        });
      }
      return out;
    };

    const primary = await run(query);
    if (primary.length > 0) return primary;
    const concise = buildConciseFallbackQuery(query, 2);
    if (concise && concise.toLowerCase() !== query.toLowerCase()) {
      return await run(concise);
    }
    return [];
  } catch {
    return [];
  }
}

async function searchStackOverflow(query: string, limit: number, timeoutMs: number): Promise<WebSearchResult[]> {
  try {
    const run = async (q: string): Promise<WebSearchResult[]> => {
      const url = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&site=stackoverflow&pagesize=${limit}&q=${encodeURIComponent(q)}`;
      const res = await fetchWithTimeout(url, timeoutMs);
      if (!res.ok) return [];
      const data = (await res.json()) as {
        items?: Array<{
          title?: string;
          link?: string;
          score?: number;
          is_answered?: boolean;
          tags?: string[];
        }>;
      };
      const items = data.items;
      if (!Array.isArray(items)) return [];
      const out: WebSearchResult[] = [];
      for (const item of items.slice(0, limit)) {
        if (!item.title || !item.link) continue;
        const safeUrl = sanitizeExternalUrl(item.link);
        if (!safeUrl) continue;
        const tagStr = Array.isArray(item.tags) ? item.tags.slice(0, 4).join(', ') : '';
        out.push({
          title: stripHtmlTags(item.title).slice(0, 140),
          url: safeUrl,
          snippet: `StackOverflow (${item.is_answered ? 'answered' : 'open'}, score ${item.score ?? 0})${tagStr ? ` [${tagStr}]` : ''}`,
          source: 'stackoverflow',
        });
      }
      return out;
    };

    const primary = await run(query);
    if (primary.length > 0) return primary;
    const concise = buildConciseFallbackQuery(query, 2);
    if (concise && concise.toLowerCase() !== query.toLowerCase()) {
      return await run(concise);
    }
    return [];
  } catch {
    return [];
  }
}

async function searchHackerNews(query: string, limit: number, timeoutMs: number): Promise<WebSearchResult[]> {
  try {
    const run = async (q: string): Promise<WebSearchResult[]> => {
      const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=${limit}`;
      const res = await fetchWithTimeout(url, timeoutMs);
      if (!res.ok) return [];
      const data = (await res.json()) as {
        hits?: Array<{
          objectID?: string;
          title?: string | null;
          url?: string | null;
          points?: number | null;
          num_comments?: number | null;
          story_text?: string | null;
        }>;
      };
      const hits = data.hits;
      if (!Array.isArray(hits)) return [];
      const out: WebSearchResult[] = [];
      for (const hit of hits.slice(0, limit)) {
        if (!hit.title) continue;
        const fallbackHnUrl = hit.objectID ? `https://news.ycombinator.com/item?id=${encodeURIComponent(hit.objectID)}` : '';
        const safeUrl = sanitizeExternalUrl(hit.url || fallbackHnUrl);
        if (!safeUrl) continue;
        const textPreview = hit.story_text ? ` — ${stripHtmlTags(hit.story_text).slice(0, 150)}` : '';
        out.push({
          title: stripHtmlTags(hit.title).slice(0, 140),
          url: safeUrl,
          snippet: `Hacker News (${hit.points ?? 0} pts, ${hit.num_comments ?? 0} comments)${textPreview}`,
          source: 'hackernews',
        });
      }
      return out;
    };

    const primary = await run(query);
    if (primary.length > 0) return primary;
    const concise = buildConciseFallbackQuery(query, 2);
    if (concise && concise.toLowerCase() !== query.toLowerCase()) {
      return await run(concise);
    }
    return [];
  } catch {
    return [];
  }
}

export function shouldAutoSearch(message: string): boolean {
  const clean = (message || '').trim().toLowerCase();
  if (clean.length < 6) return false;
  return /\b(?:search|look\s*up|find\s+online|google|duckduckgo|web|latest|current|recent|new\s+release|documentation|docs|benchmark|paper|arxiv|github|repo|cve|vulnerability|error\s+ts\d+|how\s+to|best\s+practice|compare|vs\.?|alternative)\b/.test(
    clean
  );
}

/**
 * Returns a clean web-search query ONLY when errorText represents a genuinely searchable
 * compiler or runtime error (e.g. TS2339, TypeError, Cannot find module). Returns '' for
 * internal engine messages like "searchBlock did not match" or "no-op".
 */
export function extractSearchableErrorQuery(errorText?: string): string {
  if (!errorText || typeof errorText !== 'string') return '';
  const tsMatch = errorText.match(/error\s+(TS\d+):\s*([^\n|]{6,100})/i);
  if (tsMatch) {
    return `TypeScript ${tsMatch[1]} ${tsMatch[2].replace(/['"`{}]/g, '').trim()}`.slice(0, 140);
  }
  const modMatch = errorText.match(/Cannot find module\s+['"]([^'"]{2,80})['"]/i);
  if (modMatch) {
    return `TypeScript Cannot find module ${modMatch[1]}`.slice(0, 120);
  }
  const runtimeMatch = errorText.match(
    /\b(TypeError|ReferenceError|SyntaxError|RangeError|URIError):\s*([^\n|]{6,100})/
  );
  if (runtimeMatch) {
    return `JavaScript ${runtimeMatch[1]} ${runtimeMatch[2].replace(/['"`{}]/g, '').trim()}`.slice(0, 140);
  }
  return '';
}

export function buildSearchQueryFromContext(params: {
  filePath?: string;
  errorText?: string;
  topic?: string;
}): string {
  if (params.topic && params.topic.trim().length >= 3) {
    return params.topic.trim().replace(/\s+/g, ' ').slice(0, 160);
  }
  if (params.errorText) {
    const searchable = extractSearchableErrorQuery(params.errorText);
    if (searchable) return searchable;
  }
  if (params.filePath) {
    const stem = params.filePath
      .split('/')
      .pop()
      ?.replace(/\.(?:tsx?|jsx?|py|cs|md)$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim();
    if (stem && stem.length >= 3 && stem !== 'route' && stem !== 'page' && stem !== 'index') {
      return `TypeScript ${stem}`.slice(0, 120);
    }
  }
  return '';
}

function storeInCache(key: string, results: WebSearchResult[]): void {
  if (searchCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey) searchCache.delete(oldestKey);
  }
  searchCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, results });
}

export async function autoSearchWeb(
  rawQuery: string,
  options: WebSearchOptions = {}
): Promise<WebSearchResult[]> {
  const query = (rawQuery || '').trim().replace(/\s+/g, ' ').slice(0, 200);
  if (query.length < 3) return [];

  const maxResults = Math.max(1, Math.min(12, Math.floor(options.maxResults ?? 6)));
  const timeoutMs = Math.max(1000, Math.min(10000, Math.floor(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)));
  const sources: WebSearchSource[] =
    options.sources && options.sources.length > 0
      ? options.sources
      : ['duckduckgo', 'wikipedia', 'github', 'stackoverflow', 'hackernews'];

  const cacheKey = `${sources.slice().sort().join(',')}|${maxResults}|${query.toLowerCase()}`;
  if (!options.skipCache) {
    const cached = searchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.results;
    }
  }

  const perSourceLimit = Math.max(2, Math.ceil(maxResults / Math.min(sources.length, 2)));
  const tasks: Array<Promise<WebSearchResult[]>> = [];
  for (const src of sources) {
    if (src === 'duckduckgo') tasks.push(searchDuckDuckGo(query, perSourceLimit, timeoutMs));
    else if (src === 'wikipedia') tasks.push(searchWikipedia(query, Math.min(perSourceLimit, 2), timeoutMs));
    else if (src === 'github') tasks.push(searchGithubRepos(query, Math.min(perSourceLimit, 3), timeoutMs));
    else if (src === 'stackoverflow') tasks.push(searchStackOverflow(query, Math.min(perSourceLimit, 2), timeoutMs));
    else if (src === 'hackernews') tasks.push(searchHackerNews(query, Math.min(perSourceLimit, 2), timeoutMs));
  }

  const settled = await Promise.allSettled(tasks);
  const seenUrls = new Set<string>();
  const combined: WebSearchResult[] = [];
  for (const s of settled) {
    if (s.status !== 'fulfilled') continue;
    for (const item of s.value) {
      if (seenUrls.has(item.url)) continue;
      seenUrls.add(item.url);
      combined.push(item);
      if (combined.length >= maxResults) break;
    }
    if (combined.length >= maxResults) break;
  }

  if (combined.length > 0) {
    storeInCache(cacheKey, combined);
  }
  return combined;
}

export function formatWebSearchContext(results: WebSearchResult[], query: string): string {
  if (!Array.isArray(results) || results.length === 0) return '';
  const lines = results.map(
    (r, idx) =>
      `${idx + 1}. [${r.source.toUpperCase()}] ${scrubPromptContext(r.title, 120)} — ${r.url}\n   ${scrubPromptContext(r.snippet, 220)}`
  );
  return `LIVE WEB SEARCH CONTEXT (query: "${scrubPromptContext(query, 120)}"):\n${lines.join('\n')}`;
}
