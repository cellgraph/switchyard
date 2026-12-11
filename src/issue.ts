/** The branch an issue run's PR comes from: `issue/<number>`. */
export function issueBranch(number: number): string {
  return `issue/${number}`;
}

/**
 * What an issue body lacks to be run, written like a plan increment: a `**Goal:**` line with
 * text, and a `**Done when:**` line followed by a list of checks. Empty if it has both.
 */
export function issueProblems(body: string): string[] {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const problems: string[] = [];
  if (!lines.some((line) => /^\*\*Goal:\*\* *\S/.test(line))) {
    problems.push("a **Goal:** line that states the goal");
  }
  const done = lines.findIndex((line) => /^\*\*Done when:\*\*\s*$/.test(line));
  const first = done === -1 ? undefined : lines.slice(done + 1).find((line) => line.trim() !== "");
  if (first === undefined || !/^ *[-*+] +\S/.test(first)) {
    problems.push("a **Done when:** line followed by a list of checks");
  }
  return problems;
}
