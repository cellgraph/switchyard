import type { MergeMethod } from "./config.ts";

export type OpenPullRequest = {
  number: number;
  url: string;
  headSha: string;
  /** The branch the PR comes from and the branch it targets. */
  head: string;
  base: string;
  draft: boolean;
  sameRepository: boolean;
  labels: string[];
};

export type PullRequest = { number: number; url: string; merged: boolean };

/** An issue, or a PR read through the issues API. */
export type Issue = {
  number: number;
  url: string;
  open: boolean;
  pullRequest: boolean;
  body: string;
};

export type Repository = { defaultBranch: string; url: string };

export type Review = { id: number; author: string; commitId: string; body: string };

/** A PR that merged, with its description. */
export type MergedPullRequest = { number: number; body: string; mergedAt: string };

export type RateLimit = { limit: number; remaining: number; resetAt: string };

// GitHub caps a page at 100. More PRs, reviews or check runs than that is beyond this
// dispatcher's scale.
const pageSize = 100;

export function parsePullRequests(data: unknown, repository: string): OpenPullRequest[] {
  if (!Array.isArray(data)) throw new Error(`Expected a list of pull requests`);
  return data.map((item: unknown) => {
    const pr = item as {
      number?: unknown;
      html_url?: unknown;
      draft?: unknown;
      head?: { sha?: unknown; ref?: unknown; repo?: { full_name?: unknown } | null };
      base?: { ref?: unknown };
      labels?: { name?: unknown }[];
    };
    if (
      typeof pr.number !== "number" ||
      typeof pr.html_url !== "string" ||
      typeof pr.draft !== "boolean" ||
      typeof pr.head?.sha !== "string" ||
      typeof pr.head.ref !== "string" ||
      typeof pr.base?.ref !== "string" ||
      !Array.isArray(pr.labels) ||
      pr.labels.some((label) => typeof label?.name !== "string")
    ) {
      throw new Error(`Unexpected pull request shape`);
    }
    return {
      number: pr.number,
      url: pr.html_url,
      headSha: pr.head.sha,
      head: pr.head.ref,
      base: pr.base.ref,
      draft: pr.draft,
      // A deleted fork leaves head.repo null; treat it as external. GitHub accepts any case in
      // a configured name but returns the canonical case, so compare without case.
      sameRepository:
        typeof pr.head.repo?.full_name === "string" &&
        pr.head.repo.full_name.toLowerCase() === repository.toLowerCase(),
      labels: pr.labels.map((label) => label.name as string),
    };
  });
}

export function parseReviews(data: unknown): Review[] {
  if (!Array.isArray(data)) throw new Error(`Expected a list of reviews`);
  return data.map((item: unknown) => {
    const review = item as {
      id?: unknown;
      user?: { login?: unknown } | null;
      commit_id?: unknown;
      body?: unknown;
    };
    if (typeof review.id !== "number" || typeof review.commit_id !== "string") {
      throw new Error(`Unexpected review shape`);
    }
    // A deleted account leaves user null; such a review can't be an engineer's.
    return {
      id: review.id,
      author: typeof review.user?.login === "string" ? review.user.login : "",
      commitId: review.commit_id,
      body: typeof review.body === "string" ? review.body : "",
    };
  });
}

/**
 * Whether any check run on a commit has completed without success, neutral or skipped. Pending
 * or absent checks aren't failures: the repository's rules decide whether a merge waits for
 * them. (ADR-0009)
 */
export function parseChecksFailed(data: unknown): boolean {
  const runs = (data as { check_runs?: unknown })?.check_runs;
  if (!Array.isArray(runs)) throw new Error(`Expected a list of check runs`);
  return runs.some((item) => {
    const run = item as { status?: unknown; conclusion?: unknown };
    return (
      run.status === "completed" &&
      !["success", "neutral", "skipped"].includes(run.conclusion as string)
    );
  });
}

/** The merged PRs in a list of closed ones, oldest first. An empty description reads as "". */
export function parseMergedPullRequests(data: unknown): MergedPullRequest[] {
  if (!Array.isArray(data)) throw new Error(`Expected a list of pull requests`);
  return data
    .map((item: unknown) => {
      const pr = item as { number?: unknown; body?: unknown; merged_at?: unknown };
      if (typeof pr.number !== "number") throw new Error(`Unexpected pull request shape`);
      return {
        number: pr.number,
        body: typeof pr.body === "string" ? pr.body : "",
        mergedAt: typeof pr.merged_at === "string" ? pr.merged_at : "",
      };
    })
    .filter((pr) => pr.mergedAt !== "")
    .sort((a, b) => a.number - b.number);
}

export function parsePullRequest(data: unknown): PullRequest {
  const pr = data as { number?: unknown; html_url?: unknown; merged_at?: unknown } | null;
  if (typeof pr?.number !== "number" || typeof pr.html_url !== "string") {
    throw new Error(`Unexpected pull request shape`);
  }
  return { number: pr.number, url: pr.html_url, merged: typeof pr.merged_at === "string" };
}

export function parseIssue(data: unknown): Issue {
  const issue = data as {
    number?: unknown;
    html_url?: unknown;
    state?: unknown;
    body?: unknown;
    pull_request?: unknown;
  } | null;
  if (
    typeof issue?.number !== "number" ||
    typeof issue.html_url !== "string" ||
    typeof issue.state !== "string"
  ) {
    throw new Error(`Unexpected issue shape`);
  }
  return {
    number: issue.number,
    url: issue.html_url,
    open: issue.state === "open",
    // The issues API returns PRs too, marked with a pull_request object.
    pullRequest: issue.pull_request != null,
    body: typeof issue.body === "string" ? issue.body : "",
  };
}

export function parseRepository(data: unknown): Repository {
  const repo = data as { default_branch?: unknown; html_url?: unknown } | null;
  if (typeof repo?.default_branch !== "string" || typeof repo.html_url !== "string") {
    throw new Error(`Unexpected repository shape`);
  }
  return { defaultBranch: repo.default_branch, url: repo.html_url };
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
 * Reads and writes GitHub through the configured URL. Engineers and the dispatcher share one rate
 * limit, so the caller records `rateLimit` from every response.
 *
 * The only merge this client makes is of an increment PR into its plan branch: Switchyard has
 * no code path that merges into a default branch. (ADR-0009)
 */
export class GitHub {
  rateLimit: RateLimit | null = null;
  readonly #apiUrl: string;

  constructor(apiUrl: string) {
    this.#apiUrl = apiUrl;
  }

  async #request(
    path: string,
    options: { method?: string; body?: unknown; accept?: string } = {},
  ): Promise<Response> {
    const response = await fetch(`${this.#apiUrl}/${path}`, {
      method: options.method ?? "GET",
      headers: {
        accept: options.accept ?? "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: options.body === undefined ? null : JSON.stringify(options.body),
      signal: AbortSignal.timeout(30_000),
    });
    this.rateLimit = readRateLimit(response.headers) ?? this.rateLimit;
    if (!response.ok) {
      throw new Error(
        `GitHub returned ${response.status}: ${(await response.text()).slice(0, 200)}`,
      );
    }
    return response;
  }

  async #get(path: string): Promise<unknown> {
    const response = await this.#request(path);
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

  async pullRequest(repository: string, number: number) {
    return parsePullRequest(await this.#get(`repos/${repository}/pulls/${number}`));
  }

  async reviews(repository: string, number: number) {
    return parseReviews(
      await this.#get(`repos/${repository}/pulls/${number}/reviews?per_page=${pageSize}`),
    );
  }

  /**
   * The most recently created PRs merged into a branch, such as a plan's increment PRs. Reads only
   * the newest page: earlier runs of a plan leave older PRs on the same branch name, and the
   * caller keeps only the current run's.
   */
  async mergedPullRequests(repository: string, base: string) {
    const response = await this.#request(
      `repos/${repository}/pulls?state=closed&base=${encodeURIComponent(base)}&sort=created&direction=desc&per_page=${pageSize}`,
    );
    return parseMergedPullRequests(await response.json());
  }

  async checksFailed(repository: string, sha: string) {
    return parseChecksFailed(
      await this.#get(`repos/${repository}/commits/${sha}/check-runs?per_page=${pageSize}`),
    );
  }

  async issue(repository: string, number: number) {
    return parseIssue(await this.#get(`repos/${repository}/issues/${number}`));
  }

  async repository(repository: string) {
    return parseRepository(await this.#get(`repos/${repository}`));
  }

  /** A file's text on a branch. */
  async file(repository: string, path: string, ref: string): Promise<string> {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const response = await this.#request(
      `repos/${repository}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
      { accept: "application/vnd.github.raw+json" },
    );
    return response.text();
  }

  /** Creates a branch at the head of another. Fails if the branch already exists. */
  async createBranch(repository: string, branch: string, from: string) {
    const ref = (await this.#get(`repos/${repository}/git/ref/heads/${from}`)) as {
      object?: { sha?: unknown };
    };
    if (typeof ref.object?.sha !== "string") throw new Error(`Unexpected ref shape`);
    // The branch name travels in the body: the GitHub proxy rejects slashes in branch names in
    // request paths.
    await this.#request(`repos/${repository}/git/refs`, {
      method: "POST",
      body: { ref: `refs/heads/${branch}`, sha: ref.object.sha },
    });
  }

  /**
   * Merges an increment PR into its plan branch, only if its head is still `headSha`. Rejects
   * any other base before asking GitHub.
   */
  async mergeIntoPlanBranch(
    repository: string,
    pr: { number: number; headSha: string; base: string },
    plan: { branch: string; defaultBranch: string },
    method: MergeMethod,
  ) {
    if (pr.base !== plan.branch || plan.branch === plan.defaultBranch) {
      throw new Error(`#${pr.number} targets ${pr.base}, not the plan branch ${plan.branch}`);
    }
    await this.#request(`repos/${repository}/pulls/${pr.number}/merge`, {
      method: "PUT",
      body: { sha: pr.headSha, merge_method: method },
    });
  }

  /** Posts a comment on a PR's conversation. */
  async comment(repository: string, number: number, body: string) {
    await this.#request(`repos/${repository}/issues/${number}/comments`, {
      method: "POST",
      body: { body },
    });
  }

  async createPullRequest(
    repository: string,
    fields: { head: string; base: string; title: string; body: string },
  ) {
    const response = await this.#request(`repos/${repository}/pulls`, {
      method: "POST",
      body: fields,
    });
    return parsePullRequest(await response.json());
  }
}
