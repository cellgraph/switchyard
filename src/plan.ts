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

/** The heading engineers write notes for the operator under, in a PR description or review body. */
export const notesHeading = "Notes for the operator";

/**
 * The text under a `Notes for the operator` heading of any level, up to the next heading of the
 * same or a higher level outside a code block. Null if there's none or it's empty.
 */
export function operatorNotes(text: string): string | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^#{1,6} +notes for the operator\s*$/i.test(line));
  if (start === -1) return null;
  const level = /^#+/.exec(lines[start]!)![0].length;
  // A `#` line inside a fenced code block is a comment, not a heading.
  let fenced = false;
  const end = lines.slice(start + 1).findIndex((line) => {
    if (/^ {0,3}(```|~~~)/.test(line)) fenced = !fenced;
    return !fenced && new RegExp(`^#{1,${level}} `).test(line);
  });
  const notes = lines
    .slice(start + 1, end === -1 ? undefined : start + 1 + end)
    .join("\n")
    .trim();
  return notes === "" ? null : notes;
}

/**
 * The plan PR's section gathering the notes for the operator from its increment PRs'
 * descriptions and reviews, or "" if they have none.
 */
export function planNotes(
  prs: { number: number; body: string; reviews: { body: string }[] }[],
): string {
  const notes = prs.flatMap((pr) =>
    [pr.body, ...pr.reviews.map((review) => review.body)]
      .map(operatorNotes)
      .filter((text) => text !== null)
      .map((text) => `From #${pr.number}:\n\n${text}`),
  );
  return notes.length === 0 ? "" : `\n\n## ${notesHeading}\n\n${notes.join("\n\n")}`;
}
