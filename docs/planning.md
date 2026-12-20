# Planning guide

A plan describes a chunk of working functionality the operator will review and test as a whole. Switchyard runs its increments on a plan branch and opens one PR to the default branch at the end. [ADR-0008](adr/0008-run-plans-unattended.md)

Every sentence in an increment is a requirement. Reviewers check the PR against it, and the Implementer treats it as binding. Keep plans short enough that the operator would notice anything they didn't want.

## Format

```markdown
# Plan NNN — Title

One or two sentences: what the operator can do or see when the plan is done.

## Increments

### 1. Short title

**Goal:** One or two sentences about the outcome, not the design.

**Done when:**

- An observable check the operator could perform.
- Three to six of these.

**Out of scope:** Only things an engineer would plausibly be tempted to do.

**Open questions:** Proposed requirements awaiting the operator's yes or no.
```

## Rules

- **The operator owns Goal and Done when.** The chief or an engineer may draft them. Only the operator's edits make them requirements.
- **Propose, don't impose.** A chief or engineer that thinks a requirement is missing adds it to Open questions. It doesn't write it into scope.
- **Avoid absolute words.** "Exactly", "any" and "all" invite reviews of inputs nobody uses. Name the cases that matter.
- **Describe what, not how.** Implementation design belongs to the Implementer and the PR description. Reference ADRs instead of restating them.
- **Aim for about 150 words per increment.** If an increment needs more, split it or move background into an ADR.
- **Keep operating procedures out.** Deployment steps, operator command sequences, execution IDs and SHAs don't belong in plans. A procedure that runs more than once belongs in a script.
- **Size increments for one PR.** Each increment should be reviewable on its own and leave the plan branch working.
- **Edit in place.** To change a plan, edit it on the default branch. Later increments use the new text. History lives in Git.
- **Review plans for cuts.** Plan review asks one question: is this the smallest plan that reaches the goal? Anything that doesn't serve a Done-when check is a candidate for removal, and so is anything that builds what the tools or runtime already do natively.

## After a plan

When reviewing the plan branch, note:

- what paged you
- which increments took the most review rounds
- which requirements surprised you

Fix the cause in the plan format, the role instructions or `AGENTS.md`, not with more plan text next time.
