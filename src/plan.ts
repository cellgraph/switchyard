import { basename } from "node:path";

/** `docs/plans/007-unattended-plan-execution.md` runs on `plan/007-unattended-plan-execution`. */
export function planBranch(path: string): string | null {
  const name = basename(path, ".md");
  return path.endsWith(".md") && /^[\w][\w.-]*$/.test(name) ? `plan/${name}` : null;
}

/**
 * The branch increment `n` of a plan is implemented on: `increment/<plan-file-name>/<n>`. Outside
 * `plan/` so it can't name another plan's branch.
 */
export function incrementBranch(planBranch: string, n: number): string {
  return `increment/${planBranch.replace(/^plan\//, "")}/${n}`;
}

/** The plan's `# Title` line, without the marker. */
export function planTitle(text: string): string | null {
  return /^# +(.+?)\s*$/m.exec(text)?.[1] ?? null;
}

export type Increment = { title: string; text: string };

/**
 * Increment `n` as the planning guide writes it: from its `### n. Title` heading to the next
 * heading of the same or a higher level. Null if the plan has no such increment.
 */
export function planIncrement(text: string, n: number): Increment | null {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => new RegExp(`^### +${n}\\. +\\S`).test(line));
  if (start === -1) return null;
  const length = lines.slice(start + 1).findIndex((line) => /^#{1,3} /.test(line));
  const section = lines.slice(start, length === -1 ? undefined : start + 1 + length);
  return {
    title: section[0]!.replace(new RegExp(`^### +${n}\\. +`), "").trim(),
    text: section.join("\n").trim(),
  };
}
