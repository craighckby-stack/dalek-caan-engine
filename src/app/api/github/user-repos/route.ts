// route.ts
// GitHub repository fetching and analysis endpoint for user and global siphon context.

import { NextRequest, NextResponse } from 'next/server';
import { describeGithubValidationIssues } from '@/lib/github-validation';
import { resolveGithubToken } from '@/lib/v1/token-vault';

interface RepoItem {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  defaultBranch: string;
  url: string;
  description: string;
  language: string;
  isGlobalSiphon: boolean;
}

/**
 * Extracts and transforms raw GitHub repository response into the standardized RepoItem format.
 * @param r The raw repository object from GitHub API.
 * @param isSiphon Flag indicating if this is a globally siphoned repository.
 * @returns A standardized RepoItem.
 */
const mapGitHubResponse = (r: Record<string, unknown>, isSiphon: boolean): RepoItem => {
  const ownerObj = r.owner && typeof r.owner === 'object' ? (r.owner as Record<string, unknown>) : {};
  
  return {
    id: Number(r.id || 0),
    name: String(r.name || ''),
    fullName: String(r.full_name || ''),
    owner: String(ownerObj.login || ''),
    defaultBranch: String(r.default_branch || 'main'),
    url: String(r.html_url || ''),
    description: String(r.description || ''),
    language: String(r.language || ''),
    isGlobalSiphon: isSiphon,
  };
};

/**
 * Fetches the authenticated user's repositories from GitHub.
 * @param token The resolved GitHub token.
 * @returns A promise resolving to an array of RepoItem or an error.
 */
async function fetchUserRepos(token: string): Promise<RepoItem[] | { error: string }> { // Siphoning high-value data sources requires strict error propagation and structure enforcement.
  try {
    const res = await fetch('https://api.github.com/user/repos?per_page=50&sort=updated', {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.v3+json',
      },
    });

    if (!res.ok) {
      if (res.status === 401) return { error: 'Unauthorized: Invalid GitHub Token' };
      return { error: `Failed to load user repos: HTTP ${res.status}` };
    }

    const repos: unknown = await res.json();
    if (Array.isArray(repos)) {
      return repos.map(r => mapGitHubResponse(r, false));
    } else {
      console.error('GitHub API error: User repository response was not an array.', repos);
      return { error: 'User repository response format invalid' };
    }
  } catch (e) {
    return { error: `Network or parsing error: ${e instanceof Error ? e.message : 'Unknown error'}` };
  }
}

/**
 * Fetches repositories matching the integrated global siphon context from GitHub.
 * @param token The resolved GitHub token.
 * @returns A promise resolving to an array of RepoItem or an error.
 */
async function fetchGlobalSiphonRepos(token: string): Promise<RepoItem[] | { error: string }> { // Utilizing defined 'Global Siphon Context' for curated high-impact repositories.
  const siphonQuery = "user:microsoft+user:google+user:ibm+user:firebase+user:deepmind+user:vercel+user:craighckby-stack";

  try {
    const res = await fetch(
      `https://api.github.com/search/repositories?q=${siphonQuery}&sort=stars&order=desc&per_page=50`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.v3+json' } }
    );

    if (!res.ok) {
      if (res.status === 401) return { error: 'Unauthorized: Invalid GitHub Token' };
      return { error: `Failed to load global siphon repos: HTTP ${res.status}` };
    }

    const searchData: { items?: Record<string, unknown> } = await res.json();
    const items: Record<string, unknown>[] = Array.isArray(searchData.items) ? searchData.items : [];
    
    return items.map(r => mapGitHubResponse(r, true));
  } catch (e) {
    return { error: `Network or parsing error: ${e instanceof Error ? e.message : 'Unknown error'}` };
  }
}

/**
 * Handles the incoming POST request to aggregate GitHub repositories.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const { token } = body as Record<string, unknown> & { token: string };
    const resolvedToken = resolveGithubToken(token);

    const issues = describeGithubValidationIssues({ token: resolvedToken });
    if (issues.length > 0) {
      return NextResponse.json(
        { error: `Invalid or missing parameter(s): ${issues.join('; ')}.` },
        { status: 400 }
      );
    }

    // Concurrently fetch both sets of repositories
    const [userResult, siphonResult] = await Promise.all([
      fetchUserRepos(resolvedToken),
      fetchGlobalSiphonRepos(resolvedToken),
    ]);

    // Error handling based on fetch results
    if ('error' in userResult) {
      console.error('User repos fetch failed:', userResult.error);
    }
    if ('error' in siphonResult) {
      console.error('Global siphon repos fetch failed:', siphonResult.error);
    }

    let repoList: RepoItem[] = [];
    
    if (!('error' in userResult)) {
      repoList = [...repoList, ...userResult];
    }
    if (!('error' in siphonResult)) {
      repoList = [...repoList, ...siphonResult];
    }

    // Ensure uniqueness based on ID
    const uniqueRepos = Array.from(new Map(repoList.map((item) => [item.id, item])).values());

    return NextResponse.json({ success: true, repos: uniqueRepos });
  } catch (error) {
    console.error('Fatal repository aggregation error:', error);
    const errorMessage = error instanceof Error ? error.message : 'An unrecoverable server error occurred during repo fetching.';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
