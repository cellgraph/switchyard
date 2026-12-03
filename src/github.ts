export type OpenPullRequest = {
  number: number;
  headSha: string;
  draft: boolean;
  sameRepository: boolean;
};

export type RateLimit = { limit: number; remaining: number; resetAt: string };

export type PullRequestListing =
  | {
      changed: true;
      etag: string | null;
      pullRequests: OpenPullRequest[];
      rateLimit: RateLimit | null;
    }
  | { changed: false; rateLimit: RateLimit | null };

// GitHub caps a page at 100. Following pagination would complicate the ETag check, and a
// repository with more open PRs than that is beyond this controller's scale.
const pageSize = 100;

export function parsePullRequests(data: unknown, repository: string): OpenPullRequest[] {
  if (!Array.isArray(data)) throw new Error(`Expected a list of pull requests`);
  return data.map((item: unknown) => {
    const pr = item as {
      number?: unknown;
      draft?: unknown;
      head?: { sha?: unknown; repo?: { full_name?: unknown } | null };
    };
    if (
      typeof pr.number !== "number" ||
      typeof pr.draft !== "boolean" ||
      typeof pr.head?.sha !== "string"
    ) {
      throw new Error(`Unexpected pull request shape`);
    }
    return {
      number: pr.number,
      headSha: pr.head.sha,
      draft: pr.draft,
      // A deleted fork leaves head.repo null; treat it as external. GitHub accepts any case in
      // a configured name but returns the canonical case, so compare without case.
      sameRepository:
        typeof pr.head.repo?.full_name === "string" &&
        pr.head.repo.full_name.toLowerCase() === repository.toLowerCase(),
    };
  });
}

function readRateLimit(headers: Headers): RateLimit | null {
  const limit = headers.get("x-ratelimit-limit");
  const remaining = headers.get("x-ratelimit-remaining");
  const reset = headers.get("x-ratelimit-reset");
  if (limit === null || remaining === null || reset === null) return null;
  return {
    limit: Number(limit),
    remaining: Number(remaining),
    resetAt: new Date(Number(reset) * 1000).toISOString(),
  };
}

export async function listOpenPullRequests(
  apiUrl: string,
  repository: string,
  etag: string | null,
): Promise<PullRequestListing> {
  const response = await fetch(
    `${apiUrl}/repos/${repository}/pulls?state=open&per_page=${pageSize}`,
    {
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(etag === null ? {} : { "if-none-match": etag }),
      },
      signal: AbortSignal.timeout(30_000),
    },
  );
  const rateLimit = readRateLimit(response.headers);
  // A 304 doesn't count against the rate limit.
  if (response.status === 304) return { changed: false, rateLimit };
  if (!response.ok) {
    throw new Error(`GitHub returned ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }
  if (/rel="next"/.test(response.headers.get("link") ?? "")) {
    throw new Error(`More than ${pageSize} open pull requests`);
  }
  return {
    changed: true,
    etag: response.headers.get("etag"),
    pullRequests: parsePullRequests(await response.json(), repository),
    rateLimit,
  };
}
