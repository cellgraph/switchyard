export type OpenPullRequest = {
  number: number;
  url: string;
  headSha: string;
  draft: boolean;
  sameRepository: boolean;
};

export type Review = { id: number; author: string; commitId: string };

/** The combined result of every check run on a commit. */
export type Checks = "passed" | "failed" | "pending";

export type RateLimit = { limit: number; remaining: number; resetAt: string };

// GitHub caps a page at 100. More PRs, reviews or check runs than that is beyond this
// controller's scale.
const pageSize = 100;

export function parsePullRequests(data: unknown, repository: string): OpenPullRequest[] {
  if (!Array.isArray(data)) throw new Error(`Expected a list of pull requests`);
  return data.map((item: unknown) => {
    const pr = item as {
      number?: unknown;
      html_url?: unknown;
      draft?: unknown;
      head?: { sha?: unknown; repo?: { full_name?: unknown } | null };
    };
    if (
      typeof pr.number !== "number" ||
      typeof pr.html_url !== "string" ||
      typeof pr.draft !== "boolean" ||
      typeof pr.head?.sha !== "string"
    ) {
      throw new Error(`Unexpected pull request shape`);
    }
    return {
      number: pr.number,
      url: pr.html_url,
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

export function parseReviews(data: unknown): Review[] {
  if (!Array.isArray(data)) throw new Error(`Expected a list of reviews`);
  return data.map((item: unknown) => {
    const review = item as { id?: unknown; user?: { login?: unknown } | null; commit_id?: unknown };
    if (typeof review.id !== "number" || typeof review.commit_id !== "string") {
      throw new Error(`Unexpected review shape`);
    }
    // A deleted account leaves user null; such a review can't be an agent's.
    return {
      id: review.id,
      author: typeof review.user?.login === "string" ? review.user.login : "",
      commitId: review.commit_id,
    };
  });
}

/**
 * Every check run must have completed as success, neutral or skipped, and there must be at
 * least one: a head that CI hasn't reached yet isn't passing.
 */
export function parseCheckRuns(data: unknown): Checks {
  const runs = (data as { check_runs?: unknown })?.check_runs;
  if (!Array.isArray(runs)) throw new Error(`Expected a list of check runs`);
  let pending = runs.length === 0;
  for (const item of runs) {
    const run = item as { status?: unknown; conclusion?: unknown };
    if (run.status !== "completed") pending = true;
    else if (!["success", "neutral", "skipped"].includes(run.conclusion as string)) return "failed";
  }
  return pending ? "pending" : "passed";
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

/**
 * Reads GitHub through the configured URL. Agents and the controller share one rate limit, so
 * the caller records `rateLimit` from every response.
 */
export class GitHub {
  rateLimit: RateLimit | null = null;
  readonly #apiUrl: string;

  constructor(apiUrl: string) {
    this.#apiUrl = apiUrl;
  }

  async #get(path: string): Promise<unknown> {
    const response = await fetch(`${this.#apiUrl}/${path}`, {
      headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
      signal: AbortSignal.timeout(30_000),
    });
    this.rateLimit = readRateLimit(response.headers) ?? this.rateLimit;
    if (!response.ok) {
      throw new Error(
        `GitHub returned ${response.status}: ${(await response.text()).slice(0, 200)}`,
      );
    }
    if (/rel="next"/.test(response.headers.get("link") ?? "")) {
      throw new Error(`More than ${pageSize} results from ${path.split("?")[0]}`);
    }
    return response.json();
  }

  async openPullRequests(repository: string) {
    return parsePullRequests(
      await this.#get(`repos/${repository}/pulls?state=open&per_page=${pageSize}`),
      repository,
    );
  }

  async reviews(repository: string, number: number) {
    return parseReviews(
      await this.#get(`repos/${repository}/pulls/${number}/reviews?per_page=${pageSize}`),
    );
  }

  async checks(repository: string, sha: string) {
    return parseCheckRuns(
      await this.#get(`repos/${repository}/commits/${sha}/check-runs?per_page=${pageSize}`),
    );
  }
}
